import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { upgradeFromJson } from '@codama/upgrade';
import { renderKotlinFiles } from '../dist/index.js';
import { camelCase, fromV2 } from '../dist/fromV2.js';

const ADDRESS = '11111111111111111111111111111111';
const int = (format, rest = {}) => ({ kind: 'integerTypeNode', format, ...rest });
const u8 = int('u8');
const publicKey = { kind: 'publicKeyTypeNode' };
const integer = (value) => ({ kind: 'integerValueNode', value });
const link = (identifier) => ({ kind: 'definedTypeLinkNode', identifier });
const field = (identifier, type, rest = {}) => ({ kind: 'structFieldTypeNode', identifier, type, ...rest });
const struct = (...fields) => ({ kind: 'structTypeNode', fields });
const defined = (identifier, type) => ({ kind: 'definedTypeNode', identifier, type });
const account = (identifier, rest = {}) => ({ kind: 'instructionAccountNode', identifier, isWritable: false, isSigner: false, ...rest });
const instruction = (identifier, rest = {}) => ({ kind: 'instructionNode', identifier, ...rest });
const sizePrefix = (prefix) => ({ kind: 'sizePrefixTransformNode', prefix });
const fixedSize = (size) => ({ kind: 'fixedSizeTransformNode', size });
const constant = (value) => ({ defaultValue: value, defaultValueStrategy: 'omitted' });

const root = (program, version = '2.0.0') => ({
  kind: 'rootNode', standard: 'codama', version,
  program: { kind: 'programNode', identifier: 'demo', publicKey: ADDRESS, version: '0.1.0', ...program },
});
const render = (program) => renderKotlinFiles(root(program), { packageName: 'demo' }).files;
const file = (files, name) => {
  const found = [...files].find(([path]) => path.endsWith(name));
  assert.ok(found, `${name} should be generated`);
  return found[1];
};
const refused = (program, message) => assert.throws(() => render(program), message);
const typeRefused = (type, message) => refused({ definedTypes: [defined('thing', struct(field('x', type)))] }, message);

describe('Codama 2: same Kotlin as Codama 1', () => {
  const idls = ['idl', 'idl/programs'].flatMap((dir) =>
    readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => `${dir}/${name}`),
  );
  it('finds the IDLs of this repository', () => assert.ok(idls.length >= 11, `${idls.length} IDLs`));

  for (const path of idls) {
    it(path, () => {
      const json = readFileSync(path, 'utf8');
      const v2 = upgradeFromJson(json);
      assert.match(v2.version, /^2\./);
      const before = JSON.stringify(v2);
      const expected = renderKotlinFiles(JSON.parse(json), { packageName: 'demo' });
      const actual = renderKotlinFiles(v2, { packageName: 'demo' });
      assert.deepEqual([...actual.files], [...expected.files]);
      assert.deepEqual(actual.stats, expected.stats);
      assert.equal(JSON.stringify(v2), before, 'the IDL given should not change');
    });
  }
});

describe('Codama 2: what the spec writes differently', () => {
  it('uses the casing of Codama 2 for identifiers', () => {
    const names = { transfer_tokens: 'transferTokens', TransferTokens: 'transferTokens', getURL: 'getUrl', myNFTMint: 'myNftMint', token_2022: 'token2022', initializeAccount2: 'initializeAccount2' };
    for (const [identifier, expected] of Object.entries(names)) assert.equal(camelCase(identifier), expected);

    const code = file(render({ instructions: [instruction('transfer_tokens', {
      accounts: [account('from_account'), account('to', { defaultValue: { kind: 'accountValueNode', identifier: 'from_account' } })],
      data: struct(field('raw_amount', int('u64'))),
    })] }), 'TransferTokens.kt');
    assert.match(code, /fun transferTokensInstruction\(\n    fromAccount: SolanaPublicKey,\n    rawAmount: ULong,\n    to: SolanaPublicKey = fromAccount,/);
  });

  it('applies transforms from the innermost to the outermost', () => {
    const code = file(render({ definedTypes: [defined('box', struct(
      field('label', { kind: 'stringTypeNode', encoding: 'utf8', transforms: [sizePrefix(int('u32'))] }),
      field('hash', { kind: 'bytesTypeNode', transforms: [fixedSize(32), sizePrefix(u8)] }),
    ))] }), 'Box.kt');
    assert.match(code, /val label: String,/);
    assert.match(code, /w\.u32\(v\d+\.size\.toUInt\(\), bigEndian = false\)/);
    // The prefix counts the 32 bytes, so it is written around them.
    assert.match(code, /require\(v\d+\.size == 32\).*toByteArray\(\)\n\s+w\.u8\(w\.fits\(/);
  });

  it('is little-endian unless told otherwise', () => {
    const code = file(render({ definedTypes: [defined('n', struct(field('a', int('u16')), field('b', int('u16', { endian: 'be' }))))] }), 'N.kt');
    assert.match(code, /w\.u16\(a, bigEndian = false\)/);
    assert.match(code, /w\.u16\(b, bigEndian = true\)/);
  });

  it('keeps big integers exact', () => {
    const code = file(render({ instructions: [instruction('burn', { data: struct(
      field('max', int('u64'), { defaultValue: integer('18446744073709551615') }),
      field('min', int('i64'), { defaultValue: integer('-9223372036854775808') }),
      field('huge', int('u128'), { defaultValue: integer('340282366920938463463374607431768211455') }),
      field('ratio', { kind: 'floatTypeNode', format: 'f64' }, { defaultValue: { kind: 'floatValueNode', value: '1500' } }),
    ) })] }), 'Burn.kt');
    assert.match(code, /max: ULong = 18446744073709551615uL,/);
    assert.match(code, /min: Long = Long\.MIN_VALUE,/);
    assert.match(code, /huge: BigInteger = BigInteger\("340282366920938463463374607431768211455"\),/);
    assert.match(code, /ratio: Double = 1500\.0,/);
  });

  it('reads the number inside amounts, dates and durations', () => {
    const code = file(render({ definedTypes: [defined('n', struct(
      field('price', { kind: 'fixedPointTypeNode', scale: 6, unit: 'USDC', number: int('u64') }),
      field('at', { kind: 'dateTimeTypeNode', ticksPerSecond: 1000, number: int('i64') }),
      field('lasts', { kind: 'durationTypeNode', number: int('u32') }),
    ))] }), 'N.kt');
    assert.match(code, /val price: ULong,\n    val at: Long,\n    val lasts: UInt,/);
  });

  it('tells enum variants apart by their data', () => {
    const variant = (identifier, data, rest = {}) => ({ kind: 'enumVariantTypeNode', identifier, ...(data ? { data } : {}), ...rest });
    const code = file(render({ definedTypes: [defined('action', { kind: 'enumTypeNode', size: u8, variants: [
      variant('flip'),
      variant('rotate', int('u32'), { discriminator: 7 }),
      variant('move_to', struct(field('x', int('i32')))),
      variant('pair', { kind: 'tupleTypeNode', items: [u8, publicKey] }),
    ] })] }), 'Action.kt');
    assert.match(code, /data object Flip/);
    assert.match(code, /data class Rotate\(val field0: UInt\)/);
    assert.match(code, /7 -> Rotate\(/);
    assert.match(code, /data class MoveTo\(val x: Int\)/);
    assert.match(code, /data class Pair\(val field0: UByte, val field1: SolanaPublicKey\)/);
  });

  it('writes texts, with or without translations, as comments', () => {
    const translated = { kind: 'textNode', content: 'First line.\nSecond line.', plugins: [{ kind: 'pluginNode', namespace: 'i18n.es', payload: 'Hola' }] };
    const files = render({
      instructions: [instruction('ping', { docs: translated }), instruction('quiet', { docs: '' })],
      errors: [{ kind: 'errorNode', identifier: 'too_low', code: 6000, message: { kind: 'textNode', content: 'Too low' } }],
    });
    assert.match(file(files, 'Ping.kt'), /\/\*\*\n \* First line\.\n \* Second line\.\n \*\//);
    assert.doesNotMatch(file(files, 'Quiet.kt'), /\/\*\*/);
    assert.match(file(files, 'DemoError.kt'), /TOO_LOW\(6000, "Too low"\)/);
  });

  it('names the list of extra accounts', () => {
    const extra = (rest) => file(render({ instructions: [instruction('go', { remainingAccounts: [{ kind: 'instructionRemainingAccountsNode', identifier: 'co_signers', isSigner: true, ...rest }] })] }), 'Go.kt');
    assert.match(extra({ isOptional: true }), /coSigners: List<SolanaPublicKey> = emptyList\(\),/);
    assert.match(extra({}), /coSigners: List<SolanaPublicKey>,/);
    // Found by custom code: an empty list by default would hide that something is missing.
    const plugins = [{ kind: 'pluginNode', namespace: 'codama.resolver', payload: { name: 'resolveCoSigners' } }];
    assert.match(extra({ isOptional: true, plugins }), /coSigners: List<SolanaPublicKey>,/);
  });
});

describe('Codama 2: defaults', () => {
  const provide = (identifier, node) => ({ kind: 'providedNode', identifier, node });
  const withData = (type, rest, provides = []) => ({ instructions: [instruction('go', { data: struct(field('x', type, rest)), provides })] });
  const injected = (rest = {}) => ({ kind: 'injectedValueNode', key: 'k', ...rest });

  it('follows a value the instruction provides, then the fallback', () => {
    const go = (rest, provides) => file(render(withData(u8, rest, provides)), 'Go.kt');
    assert.match(go({ defaultValue: injected() }, [provide('k', integer('4'))]), /x: UByte = 4u,/);
    assert.match(go({ defaultValue: injected({ fallback: integer('5') }) }), /x: UByte = 5u,/);
    assert.match(go({ defaultValue: injected({ fallback: integer('5') }) }, [provide('k', integer('4'))]), /x: UByte = 4u,/);
  });

  it('requires what only the app knows', () => {
    const go = (rest, provides) => file(render(withData(u8, rest, provides)), 'Go.kt');
    assert.match(go({ defaultValue: injected() }), /x: UByte,/);
    assert.match(go({ defaultValue: injected() }, [provide('k', { kind: 'accountBumpValueNode', identifier: 'vault' })]), /x: UByte,/);
    // A value that provides itself must not go round in circles.
    assert.match(go({ defaultValue: injected() }, [provide('k', injected())]), /x: UByte,/);
  });

  it('refuses a constant it cannot know', () => {
    refused(withData(u8, constant(injected())), /constant injectedValueNode/);
    // The instruction that uses this type may provide another value than the fallback.
    refused({ definedTypes: [defined('thing', struct(field('x', u8, constant(injected({ fallback: integer('1') })))))] }, /constant injectedValueNode/);
  });

  const vault = (path, seedType = int('u64')) => ({
    pdas: [{ kind: 'pdaNode', identifier: 'vault', seeds: [{ kind: 'variablePdaSeedNode', identifier: 'id', type: seedType }] }],
    instructions: [instruction('open', {
      accounts: [account('vault', { defaultValue: {
        kind: 'pdaValueNode', pda: { kind: 'pdaLinkNode', identifier: 'vault' },
        seeds: [{ kind: 'pdaSeedValueNode', identifier: 'id', value: { kind: 'dataValueNode', path } }],
      } })],
      data: struct(field('vault_id', int('u64')), field('config', link('config'))),
    })],
    definedTypes: [defined('config', struct(field('id', int('u64'))))],
  });

  it('computes an address from the instruction data', () => {
    assert.match(file(render(vault('vault_id')), 'Open.kt'), /resolvedVault = vault \?: findVaultPda\(id = vaultId, programId = programId\)/);
  });

  it('writes the size a constant seed has in front of it', () => {
    const seed = { kind: 'constantPdaSeedNode', type: { kind: 'bytesTypeNode', transforms: [sizePrefix(u8)] }, value: { kind: 'bytesValueNode', encoding: 'base16', data: '00ff' } };
    const code = file(render({ pdas: [{ kind: 'pdaNode', identifier: 'vault', seeds: [seed] }] }), 'VaultPda.kt');
    assert.match(code, /val (v\d+) = hex\("00ff"\); w\.u8\(w\.fits\(\1\.size, 255\)\.toUByte\(\)\); w\.bytes\(\1\)/);
  });

  it('requires an account computed from nested data', () => {
    const code = file(render(vault('config.id')), 'Open.kt');
    assert.match(code, /    vault: SolanaPublicKey,/);
    assert.doesNotMatch(code, /Async/);
  });
});

describe('Codama 2: refused instead of guessed', () => {
  it('nodes, attributes and values it does not know', () => {
    typeRefused({ kind: 'futureTypeNode' }, /futureTypeNode/);
    typeRefused({ ...u8, padding: 3 }, /attribute padding of integerTypeNode/);
    typeRefused(int('u256'), /number format "u256"/);
    typeRefused(int('f32'), /number format "f32" \(integerTypeNode\)/);
    typeRefused(int('toString'), /number format "toString"/);
    typeRefused(int('u16', { endian: 'middle' }), /endian "middle"/);
    typeRefused(undefined, /nothing where a node is expected/);
    refused({ instructions: [instruction('go', { optionalAccountStrategy: 'guess' })] }, /optionalAccountStrategy "guess"/);
    refused({ instructions: [instruction('go', { accounts: [{ kind: 'instructionAccountNode', identifier: 'a', isWritable: true }] })] }, /account without isSigner/);
    refused({ instructions: {} }, /that is not a list/);
  });

  it('nodes written the way of Codama 1', () => {
    typeRefused({ kind: 'numberTypeNode', format: 'u8', endian: 'le' }, /numberTypeNode/);
    refused({ instructions: [{ kind: 'instructionNode', identifier: 'go', arguments: [] }] }, /attribute arguments of instructionNode/);
  });

  it('types and transforms without Kotlin code', () => {
    for (const kind of ['mapTypeNode', 'setTypeNode', 'zeroableOptionTypeNode', 'remainderOptionTypeNode']) {
      typeRefused({ kind, item: u8 }, new RegExp(`type ${kind}`));
    }
    for (const kind of ['sentinelTransformNode', 'hiddenPrefixTransformNode', 'hiddenSuffixTransformNode', 'preOffsetTransformNode', 'postOffsetTransformNode']) {
      typeRefused({ kind: 'bytesTypeNode', transforms: [{ kind }] }, new RegExp(kind));
    }
    typeRefused({ kind: 'arrayTypeNode', item: u8, count: { kind: 'sentinelCountNode' } }, /array count sentinelCountNode/);
    typeRefused({ kind: 'bytesTypeNode', transforms: [fixedSize()] }, /fixed size: undefined is not a size/);
    typeRefused({ kind: 'bytesTypeNode', transforms: [sizePrefix({ ...u8, transforms: [fixedSize(4)] })] }, /size prefix that is not a plain integer/);
    typeRefused({ kind: 'booleanTypeNode', size: { kind: 'floatTypeNode', format: 'f32' } }, /boolean that is not a plain integer/);
  });

  it('instruction and account data that is not a struct', () => {
    refused({ definedTypes: [defined('d', struct())], instructions: [instruction('go', { data: link('d') })] }, /instruction data definedTypeLinkNode \(go\)/);
    refused({ instructions: [instruction('go', { data: { ...struct(field('x', u8)), transforms: [sizePrefix(u8)] } })] }, /instruction data sizePrefixTypeNode/);
    refused({ accounts: [{ kind: 'accountNode', identifier: 'a', data: u8 }] }, /account data numberTypeNode/);
  });

  it('anything that would end up in the code without being a number, a name or an address', () => {
    const go = (value, type = int('u64')) => ({ instructions: [instruction('go', { data: struct(field('x', type, { defaultValue: value })) })] });
    for (const value of ['1uL) ; evil(', '007', '-0', '1e3', '', 5]) refused(go(integer(value)), /number .* \(integerValueNode\)/);
    const f64 = { kind: 'floatTypeNode', format: 'f64' };
    for (const value of ['NaN', 'Infinity', '1e3', '.5']) refused(go({ kind: 'floatValueNode', value }, f64), /number .* \(floatValueNode\)/);
    refused({ accounts: [{ kind: 'accountNode', identifier: 'a', size: '1; evil()', data: struct() }] }, /is not a size/);
    refused({ definedTypes: [defined('a-b', struct())] }, /identifier "a-b"/);
    refused({ definedTypes: [defined('../up', struct())] }, /identifier "\.\.\/up"/);
    refused({ publicKey: 'nope")' }, /address/);
    refused({ publicKey: undefined }, /program address without text/);
  });

  it('versions after 2, with every problem listed at once', () => {
    assert.throws(() => renderKotlinFiles(root({}, '3.0.0'), { packageName: 'demo' }), /Codama 3\.0\.0 IDLs are not supported/);
    assert.throws(() => fromV2(root({ definedTypes: [defined('t', { kind: 'oneTypeNode' }), defined('u', { kind: 'twoTypeNode' })] })), /oneTypeNode\n  twoTypeNode/);
  });
});
