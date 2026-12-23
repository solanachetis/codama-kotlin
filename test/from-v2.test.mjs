import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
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

describe('Codama 2: what the spec writes differently', () => {
  it('leaves the IDL it is given as it was', () => {
    const idl = JSON.parse(readFileSync('idl/token.json', 'utf8'));
    renderKotlinFiles(idl, { packageName: 'demo' });
    assert.deepEqual(idl, JSON.parse(readFileSync('idl/token.json', 'utf8')));
  });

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

  it('applies the transforms of a link around the shared type', () => {
    const code = file(render({ definedTypes: [
      defined('point', struct(field('x', u8))),
      defined('label', { kind: 'stringTypeNode', encoding: 'utf8', transforms: [sizePrefix(u8)] }),
      defined('box', struct(
        field('at', { ...link('point'), transforms: [sizePrefix(int('u32'))] }),
        field('name', { ...link('label'), transforms: [sizePrefix(int('u16'))] }),
      )),
    ] }), 'Box.kt');
    assert.match(code, /val at: Point,\n    val name: String,/);
    assert.match(code, /val (v\d+) = DataWriter\(\)\.also \{ w -> at\.write\(w\) \}\.toByteArray\(\)\n\s+w\.u32\(\1\.size/);
    // The u8 of the shared type is inside, the u16 of the link is in front.
    assert.match(code, /w\.u8\(w\.fits\([^\n]*toByteArray\(\)\n\s+w\.u16\(/);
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

describe('Codama 2: data that is a shared type', () => {
  const discriminator = field('kind', u8, constant(integer('3')));
  const args = defined('transfer_args', struct(discriminator, field('raw_amount', int('u64')), field('memo', struct(field('x', u8)))));
  const same = (shared, inline, name) => assert.equal(file(render(shared), name), file(render(inline), name));

  it('gives an instruction the parameters of the struct', () => {
    const go = (data) => ({ definedTypes: [args], instructions: [instruction('go', { data })] });
    const code = file(render(go(link('transfer_args'))), 'Go.kt');
    assert.match(code, /fun goInstruction\(\n    rawAmount: ULong,\n    memo: GoMemo,\n    programId/);
    for (const name of ['Go.kt', 'DemoInstruction.kt', 'GoMemo.kt']) same(go(link('TransferArgs')), go(args.type), name);
  });

  it('gives an account the fields of the struct', () => {
    const account = (data) => ({ definedTypes: [args], accounts: [{ kind: 'accountNode', identifier: 'escrow', size: 10, data }] });
    assert.match(file(render(account(link('transfer_args'))), 'Escrow.kt'), /class Escrow\(\n    val rawAmount: ULong,\n    val memo: EscrowMemo,/);
    same(account(link('transfer_args')), account(args.type), 'Escrow.kt');
  });

  it('follows a type that is itself a link, and an account named like its type', () => {
    const files = render({
      definedTypes: [defined('alias', link('mint')), defined('mint', struct(field('supply', int('u64'))))],
      accounts: [{ kind: 'accountNode', identifier: 'mint', data: link('alias') }],
    });
    assert.match(file(files, 'accounts/Mint.kt'.replaceAll('/', sep)), /val supply: ULong,/);
    assert.match(file(files, 'types/Mint.kt'.replaceAll('/', sep)), /val supply: ULong,/);
  });

  it('uses the values that this instruction provides', () => {
    const shared = defined('args', struct(field('x', u8, { defaultValue: { kind: 'injectedValueNode', key: 'k' } })));
    const go = (value) => instruction(`go${value}`, { data: link('args'), provides: [{ kind: 'providedNode', identifier: 'k', node: integer(value) }] });
    const files = render({ definedTypes: [shared], instructions: [go('4'), go('5')] });
    assert.match(file(files, 'Go4.kt'), /x: UByte = 4u,/);
    assert.match(file(files, 'Go5.kt'), /x: UByte = 5u,/);
  });

  it('refuses what is not a plain struct', () => {
    const both = (data, message, definedTypes = []) => {
      refused({ definedTypes, instructions: [instruction('go', { data })] }, new RegExp(`instruction data ${message} \\(go\\)`));
      refused({ definedTypes, accounts: [{ kind: 'accountNode', identifier: 'go', data }] }, new RegExp(`account data ${message} \\(go\\)`));
    };
    const shared = defined('args', struct(field('x', u8)));
    both(u8, 'integerTypeNode');
    both({ kind: 'floatTypeNode', format: 'f32' }, 'floatTypeNode');
    both({ ...shared.type, transforms: [sizePrefix(u8)] }, 'sizePrefixTransformNode');
    both({ ...link('args'), transforms: [sizePrefix(u8)] }, 'sizePrefixTransformNode', [shared]);
    both({ ...link('args'), program: { kind: 'programLinkNode', identifier: 'other' } }, 'definedTypeLinkNode', [shared]);
    both(link('missing'), 'definedTypeLinkNode');
    both(link('loop'), 'definedTypeLinkNode', [defined('loop', link('loop'))]);
    both(link('amount'), 'integerTypeNode', [defined('amount', int('u64'))]);
    both(link('side'), 'enumTypeNode', [defined('side', { kind: 'enumTypeNode', size: u8, variants: [] })]);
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
    for (const path of ['config.id', 'config.fees[0]', '[0].id', 'mint.data.decimals']) {
      const code = file(render(vault(path)), 'Open.kt');
      assert.match(code, /    vault: SolanaPublicKey,/);
      assert.doesNotMatch(code, /Async/);
    }
  });

  it('requires what custom code computes', () => {
    const plugins = [{ kind: 'pluginNode', namespace: 'codama.resolver', payload: { name: 'resolveIt', dependsOn: ['data.amount'] } }];
    const code = file(render({ instructions: [instruction('go', {
      accounts: [account('vault', { plugins })],
      data: struct(field('amount', int('u64')), field('bump', u8, { plugins, defaultValueStrategy: 'omitted' })),
    })] }), 'Go.kt');
    assert.match(code, /fun goInstruction\(\n    vault: SolanaPublicKey,\n    amount: ULong,\n    bump: UByte,\n/);
  });
});

describe('Codama 2: left out', () => {
  it('changes nothing for returned data and plugins it does not know', () => {
    const go = (rest) => [...render({ instructions: [instruction('go', { data: struct(field('x', u8)), ...rest })] })];
    const plugins = [
      { kind: 'pluginNode', namespace: 'some.explorer', payload: { color: 'red' } },
      { kind: 'pluginNode', namespace: 'codama.extraArgument', payload: { identifier: 'extra', type: u8 } },
    ];
    assert.deepEqual(go({ returnData: { kind: 'futureTypeNode' }, plugins }), go({}));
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

  it('transforms it cannot apply in that order or in that place', () => {
    const text = { kind: 'stringTypeNode', encoding: 'utf8' };
    typeRefused({ ...text, transforms: [sizePrefix(int('u32')), fixedSize(36)] }, /fixed size of sizePrefixTransformNode/);
    typeRefused({ ...text, transforms: [fixedSize(36)] }, /fixed size of stringTypeNode/);
    typeRefused({ ...text, encoding: 'base58', transforms: [sizePrefix(int('u32'))] }, /string encoding "base58"/);
    typeRefused({ ...u8, transforms: [fixedSize(4)] }, /fixed size of integerTypeNode/);
    refused({ definedTypes: [defined('point', struct()), defined('box', struct(field('at', { ...link('point'), transforms: [fixedSize(8)] })))] }, /fixed size of definedTypeLinkNode/);
    // The class of the shared type would not have the bytes of the type.
    const sized = (type) => ({ definedTypes: [defined('my_box', { ...type, transforms: [sizePrefix(u8)] })] });
    refused(sized(struct(field('x', u8))), /transforms on the shared type my_box \(structTypeNode\): put them on the links/);
    refused(sized({ kind: 'tupleTypeNode', items: [u8] }), /transforms on the shared type my_box \(tupleTypeNode\)/);
    refused(sized({ kind: 'enumTypeNode', size: u8, variants: [] }), /transforms on the shared type my_box \(enumTypeNode\)/);
  });

  it('names that are the same once in Kotlin', () => {
    refused({ definedTypes: [defined('getURL', u8), defined('get_url', struct())] }, /two definedTypeNode named getUrl \(getURL, get_url\)$/);
    refused({ instructions: [instruction('go', { data: struct(field('a_b', u8), field('aB', u8)) })] }, /two structFieldTypeNode named aB \(a_b, aB\) in go$/);
    const twice = { kind: 'pdaNode', identifier: 'curve', seeds: ['mint', 'mint'].map((identifier) => ({ kind: 'variablePdaSeedNode', identifier, type: publicKey })) };
    refused({ instructions: [instruction('migrate', { accounts: [account('vault', { defaultValue: { kind: 'pdaValueNode', pda: twice } })] })] }, /named mint \(mint, mint\) in migrate\.vault\.curve$/);
    refused({ errors: [{ kind: 'errorNode', identifier: 'bad', code: 1, message: '' }, { kind: 'errorNode', identifier: 'Bad', code: 2, message: '' }] }, /two errorNode named bad/);
    // Links are not names: the same one may come twice.
    const pair = file(render({ definedTypes: [defined('point', struct()), defined('line', { kind: 'tupleTypeNode', items: [link('point'), link('point')] })] }), 'Line.kt');
    assert.match(pair, /val field0: Point,\n    val field1: Point,/);
  });

  it('with the words of Codama 2', () => {
    const one = { kind: 'floatValueNode', value: '1' };
    typeRefused({ kind: 'arrayTypeNode', item: { ...u8, transforms: [fixedSize(1)] }, count: { kind: 'remainderCountNode' } }, /^(?![^]*(numberTypeNode|fixedSizeTypeNode))/);
    refused({ definedTypes: [defined('thing', struct(field('x', { kind: 'booleanTypeNode', size: u8 }, constant(one))))] }, /constant floatValueNode \(Thing\.x\)/);
    refused({ pdas: [{ kind: 'pdaNode', identifier: 'p', seeds: [{ kind: 'constantPdaSeedNode', type: publicKey, value: integer('1') }] }] }, /constant PDA seed publicKeyTypeNode = integerValueNode/);
  });

  it('anything that would end up in the code without being a number, a name or an address', () => {
    const go = (value, type = int('u64')) => ({ instructions: [instruction('go', { data: struct(field('x', type, { defaultValue: value })) })] });
    for (const value of ['1uL) ; evil(', '007', '-0', '1e3', '', 5]) refused(go(integer(value)), /number .* \(integerValueNode\)/);
    const f64 = { kind: 'floatTypeNode', format: 'f64' };
    for (const value of ['NaN', 'Infinity', '-Infinity', '1e3', '.5']) refused(go({ kind: 'floatValueNode', value }, f64), /number .* \(floatValueNode\)/);
    refused({ accounts: [{ kind: 'accountNode', identifier: 'a', size: '1; evil()', data: struct() }] }, /is not a size/);
    refused({ definedTypes: [defined('a-b', struct())] }, /identifier "a-b"/);
    refused({ definedTypes: [defined('../up', struct())] }, /identifier "\.\.\/up"/);
    refused({ publicKey: 'nope")' }, /address/);
    refused({ publicKey: undefined }, /program address without text/);
  });

  it('other versions of Codama', () => {
    for (const version of ['3.0.0', '0.9.0', null]) {
      assert.throws(() => renderKotlinFiles(root({}, version), { packageName: 'demo' }), /reads Codama 2 IDLs, not Codama (3\.0\.0|0\.9\.0|null)$/);
    }
  });

  it('every problem at once', () => {
    assert.throws(() => fromV2(root({ definedTypes: [defined('t', { kind: 'oneTypeNode' }), defined('u', { kind: 'twoTypeNode' })] })), /oneTypeNode\n  twoTypeNode/);
  });
});
