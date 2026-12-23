import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFromRoot } from 'codama';
import * as lib from "../dist/index.js";
import { getRenderMapVisitor, renderVisitor } from '../dist/index.js';
import { constantHex } from '../dist/types.js';

const u8 = { kind: 'integerTypeNode', format: 'u8', endian: 'le' };
const link = (identifier) => ({ kind: 'definedTypeLinkNode', identifier });
const field = (identifier, type, rest = {}) => ({ kind: 'structFieldTypeNode', identifier, type, ...rest });
const struct = (...fields) => ({ kind: 'structTypeNode', fields });
const defined = (identifier, type) => ({ kind: 'definedTypeNode', identifier, type });
const account = (identifier, rest = {}) => ({ kind: 'instructionAccountNode', identifier, isWritable: false, isSigner: false, ...rest });

/** Codama leaves empty lists out of the JSON, so this root only has what a test gives it. */
const root = (program) => ({
  kind: 'rootNode', standard: 'codama', version: '2.0.0',
  program: { kind: 'programNode', identifier: 'demo', publicKey: '11111111111111111111111111111111', version: '0.1.0', ...program },
});
const render = (program) => createFromRoot(root(program)).accept(getRenderMapVisitor({ packageName: 'demo' }));
const file = (files, name) => {
  const found = [...files].find(([path]) => path.endsWith(name));
  assert.ok(found, `${name} should be generated`);
  return found[1];
};
const inTempDir = (run) => {
  const dir = mkdtempSync(join(tmpdir(), 'codama-kotlin-'));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

describe('real-world IDLs', () => {
  it('accepts instructions without accounts or data', () => {
    assert.match(file(render({ instructions: [{ kind: 'instructionNode', identifier: 'ping' }] }), 'Ping.kt'), /emptyList\(\)/);
  });

  it('makes an account required when its default has no Kotlin equivalent', () => {
    const files = render({ instructions: [{ kind: 'instructionNode', identifier: 'pay', accounts: [
      account('payer', { isSigner: true, defaultValue: { kind: 'payerValueNode' } }),
      account('owner', { defaultValue: { kind: 'accountValueNode', identifier: 'payer' } }),
    ] }] });
    const code = file(files, 'Pay.kt');
    assert.match(code, /    payer: SolanaPublicKey,/);
    assert.match(code, /    owner: SolanaPublicKey = payer,/);
  });

  it('never leaves out in silence an optional account that has a default', () => {
    const optional = (identifier, rest) => account(identifier, { isOptional: true, ...rest });
    const code = file(render({ instructions: [{ kind: 'instructionNode', identifier: 'pay', accounts: [
      optional('payer', { defaultValue: { kind: 'payerValueNode' } }),
      optional('found', { plugins: [{ kind: 'pluginNode', namespace: 'codama.resolver', payload: {} }] }),
      optional('plain'),
    ] }] }), 'Pay.kt');
    assert.match(code, /    payer: SolanaPublicKey\?,/);
    assert.match(code, /    found: SolanaPublicKey\?,/);
    assert.match(code, /    plain: SolanaPublicKey\? = null,/);
  });

  it('asks for a value that custom code finds, even when the IDL has one', () => {
    const plugins = [{ kind: 'pluginNode', namespace: 'codama.resolver', payload: { name: 'find' } }];
    const code = file(render({ instructions: [{ kind: 'instructionNode', identifier: 'pay', data: struct(field('fee', u8, { defaultValue: { kind: 'integerValueNode', value: '9' }, plugins })) }] }), 'Pay.kt');
    assert.match(code, /    fee: UByte,/);
  });

  it('tells which instructions have nothing that marks their data', () => {
    const tag = field('tag', u8, { defaultValue: { kind: 'integerValueNode', value: '1' }, defaultValueStrategy: 'omitted' });
    const instructions = [['marked', tag], ['bare', field('x', u8)]].map(([identifier, f]) => ({ kind: 'instructionNode', identifier, data: struct(f) }));
    assert.match(file(render({ instructions }), 'DemoInstruction.kt'), /Nothing marks the data of bare: it may look like another instruction\./);
  });

  it('knows the bytes of every constant it writes', () => {
    const int = (format, endian = 'le') => ({ kind: 'numberTypeNode', format, endian });
    const number = (n) => ({ kind: 'numberValueNode', number: n });
    const option = (item, fixed = false) => ({ kind: 'optionTypeNode', item, prefix: int('u8'), fixed });
    const text = { kind: 'sizePrefixTypeNode', type: { kind: 'stringTypeNode' }, prefix: int('u16', 'be') };
    const word = { kind: 'stringValueNode', string: 'hé' };
    for (const [type, value, hex] of [
      [int('i16'), number('-2'), 'feff'],
      [int('u32', 'be'), number('258'), '00000102'],
      [int('i128'), number('-1'), 'ff'.repeat(16)],
      [int('shortU16'), number('127'), '7f'],
      [int('shortU16'), number('300'), 'ac02'],
      [int('shortU16'), number('65535'), 'ffff03'],
      [int('f32'), number('1.5'), '0000c03f'],
      [int('f64', 'be'), number('-2'), 'c000000000000000'],
      [{ kind: 'booleanTypeNode', size: int('u16') }, { kind: 'booleanValueNode', boolean: true }, '0100'],
      [{ kind: 'publicKeyTypeNode' }, { kind: 'publicKeyValueNode', publicKey: '11111111111111111111111111111112' }, `${'00'.repeat(31)}01`],
      [text, word, '000368c3a9'],
      [option(text), word, '01000368c3a9'],
      [option(int('u32')), { kind: 'noneValueNode' }, '00'],
      [option(int('u32'), true), { kind: 'noneValueNode' }, '0000000000'],
      [int('u8'), word, null],
    ]) assert.equal(constantHex({ unsupported: [] }, type, value), hex);
  });

  it('does not default an account to one declared after it', () => {
    const code = file(render({ instructions: [{ kind: 'instructionNode', identifier: 'pay', accounts: [
      account('first', { defaultValue: { kind: 'accountValueNode', identifier: 'second' } }),
      account('second', { defaultValue: { kind: 'publicKeyValueNode', publicKey: '11111111111111111111111111111111' } }),
    ] }] }), 'Pay.kt');
    assert.match(code, /    first: SolanaPublicKey,/);
  });

  it('supports tuples, in structs and in enum variants', () => {
    const files = render({ definedTypes: [
      defined('pair', { kind: 'tupleTypeNode', items: [u8, { kind: 'publicKeyTypeNode' }] }),
      defined('state', { kind: 'enumTypeNode', size: u8, variants: [
        { kind: 'enumVariantTypeNode', identifier: 'empty' },
        { kind: 'enumVariantTypeNode', identifier: 'ready', data: { kind: 'tupleTypeNode', items: [link('pair')] } },
      ] }),
    ] });
    assert.match(file(files, 'Pair.kt'), /val field0: UByte,\n    val field1: SolanaPublicKey,/);
    assert.match(file(files, 'State.kt'), /data class Ready\(val field0: Pair\) : State\(\)/);
  });

  it('replaces type aliases by the type they stand for', () => {
    const files = render({ definedTypes: [
      defined('keys', { kind: 'arrayTypeNode', item: { kind: 'tupleTypeNode', items: [u8] }, count: { kind: 'prefixedCountNode', prefix: { ...u8, format: 'shortU16' } } }),
      defined('maybe', { kind: 'optionTypeNode', item: struct(field('x', u8)), prefix: u8 }),
      defined('holder', struct(field('keys', link('keys')), field('maybe', link('maybe')))),
    ] });
    assert.match(file(files, 'Holder.kt'), /val keys: List<KeysItem>,\n    val maybe: MaybeItem\?,/);
    assert.match(file(files, 'Holder.kt'), /w\.shortU16\(w\.fits\(keys\.size, 65535\)\.toUShort\(\)\)/);
    assert.ok(![...files.keys()].some((p) => p.endsWith('Keys.kt')));
  });
});

describe('never wrong bytes in silence', () => {
  const be16 = { kind: 'integerTypeNode', format: 'u16', endian: 'be' };

  it('honours big-endian prefixes and enum tags when reading and writing', () => {
    const files = render({ definedTypes: [
      defined('plain', { kind: 'enumTypeNode', size: be16, variants: [{ kind: 'enumVariantTypeNode', identifier: 'a' }] }),
      defined('rich', { kind: 'enumTypeNode', size: be16, variants: [{ kind: 'enumVariantTypeNode', identifier: 'a', data: struct(field('x', u8)) }] }),
      defined('holder', struct(
        field('list', { kind: 'arrayTypeNode', item: u8, count: { kind: 'prefixedCountNode', prefix: be16 } }),
        field('tag', link('plain')),
        field('flag', { kind: 'booleanTypeNode', size: be16 }),
      )),
    ] });
    const holder = file(files, 'Holder.kt');
    assert.doesNotMatch(holder, /[wr]\.u16\((?![^\n]*bigEndian = true)/);
    assert.equal(holder.match(/bigEndian = true/g).length, 6);
    assert.match(file(files, 'Rich.kt'), /when \(val tag = r\.u16\(bigEndian = true\)\.toInt\(\)\)/);
  });

  it('writes a constant PDA seed as its type says, or refuses it', () => {
    const pda = (type, value) => render({ pdas: [{ kind: 'pdaNode', identifier: 'vault', seeds: [{ kind: 'constantPdaSeedNode', type, value }] }] });
    const transformed = (type, transform) => ({ ...type, transforms: [...(type.transforms ?? []), transform] });
    const sized = (type, prefix) => transformed(type, { kind: 'sizePrefixTransformNode', prefix });
    const fixed = (type, size) => transformed(type, { kind: 'fixedSizeTransformNode', size });
    const string = { kind: 'stringTypeNode', encoding: 'utf8' };
    const bytes = { kind: 'bytesTypeNode' };
    const word = { kind: 'stringValueNode', string: 'vault' };
    const four = { kind: 'bytesValueNode', encoding: 'base16', data: 'deadbeef' };
    const code = (type, value) => file(pda(type, value), 'VaultPda.kt');

    assert.match(code(sized(string, be16), word), /val (v\d+) = "vault"\.encodeToByteArray\(\); w\.u16\(w\.fits\(\1\.size, 65535\)\.toUShort\(\), bigEndian = true\); w\.bytes\(\1\)/);
    assert.match(code(sized({ kind: 'publicKeyTypeNode' }, u8), { kind: 'programIdValueNode' }), /w\.bytes\(programId\.bytes\)[^\n]* w\.u8\(/);
    assert.match(code(fixed(bytes, 4), four), /        hex\("deadbeef"\),/);
    // Shorter or longer than its type: it would have to be padded or cut.
    for (const size of [3, 5]) assert.throws(() => pda(fixed(bytes, size), four), /constant PDA seed fixedSizeTransformNode = bytesValueNode/);
    assert.throws(() => pda(sized(fixed(bytes, 5), u8), four), /constant PDA seed sizePrefixTransformNode = bytesValueNode/);
    assert.throws(() => pda(fixed(string, 32), word), /constant PDA seed fixedSizeTransformNode = stringValueNode/);
    assert.throws(() => pda(transformed(bytes, { kind: 'sentinelTransformNode', sentinel: four }), four), /sentinelTransformNode \(bytesTypeNode\)/);
    assert.throws(() => pda(u8, four), /constant PDA seed integerTypeNode = bytesValueNode/);
  });

  it('uses custom discriminators of enums with data, refuses them on plain enums', () => {
    const rich = file(render({ definedTypes: [defined('rich', { kind: 'enumTypeNode', size: u8, variants: [
      { kind: 'enumVariantTypeNode', identifier: 'none', discriminator: 4 },
      { kind: 'enumVariantTypeNode', identifier: 'some', discriminator: 9, data: struct(field('x', u8)) },
    ] })] }), 'Rich.kt');
    assert.match(rich, /w\.u8\(4u\)/);
    assert.match(rich, /9 -> Some/);
    assert.throws(() => render({ definedTypes: [defined('plain', { kind: 'enumTypeNode', size: u8, variants: [{ kind: 'enumVariantTypeNode', identifier: 'a', discriminator: 5 }] })] }), /Unsupported Codama nodes:[^]*discriminator/);
  });

  it('reports unknown linked types, clashing names and unusable constants instead of crashing', () => {
    assert.throws(() => render({ definedTypes: [defined('holder', struct(field('x', link('missing'))))] }), /Unsupported Codama nodes:[^]*missing/);
    assert.throws(() => render({ instructions: [{ kind: 'instructionNode', identifier: 'go', accounts: [account('programId')] }] }), /Unsupported Codama nodes:[^]*programId/);
    assert.throws(() => render({ instructions: [{ kind: 'instructionNode', identifier: 'go', data: struct(
      field('x', u8, { defaultValue: { kind: 'payerValueNode' }, defaultValueStrategy: 'omitted' }),
    ) }] }), /Unsupported Codama nodes:[^]*go\.x/);
  });

  it('checks an omitted number field of an account by value', () => {
    const code = file(render({ accounts: [{ kind: 'accountNode', identifier: 'table', data: struct(
      field('kind', u8, { defaultValue: { kind: 'integerValueNode', value: '1' }, defaultValueStrategy: 'omitted' }),
      field('x', u8),
    ) }] }), 'Table.kt');
    assert.match(code, /val KIND: UByte get\(\) = 1u/);
    assert.match(code, /require\(r\.u8\(\) == KIND\)/);
  });

  it('escapes $ in strings and comment marks in docs', () => {
    const files = render({
      errors: [{ kind: 'errorNode', identifier: 'tooPoor', code: 1, message: 'needs $amount "now"', docs: 'see /* here */' }],
    });
    const code = file(files, 'DemoError.kt');
    assert.ok(code.includes('"needs \\$amount \\"now\\""'));
    assert.doesNotMatch(code, /see \/\*/);
  });
});

describe('writing to disk', () => {
  const generate = (dir, program = {}) => createFromRoot(root(program)).accept(renderVisitor(dir, { packageName: 'com.app' }));

  it('keeps files it did not generate and removes its own stale files', () => {
    inTempDir((dir) => {
      const mine = join(dir, 'com', 'app', 'MainActivity.kt');
      mkdirSync(join(dir, 'com', 'app'), { recursive: true });
      writeFileSync(mine, '// mine');
      generate(dir, { instructions: [{ kind: 'instructionNode', identifier: 'old' }] });
      assert.ok(existsSync(join(dir, 'com', 'app', 'instructions', 'Old.kt')));
      generate(dir);
      assert.ok(!existsSync(join(dir, 'com', 'app', 'instructions')));
      assert.equal(readFileSync(mine, 'utf8'), '// mine');
    });
  });

  it('refuses to overwrite a hand-written file', () => {
    inTempDir((dir) => {
      const mine = join(dir, 'com', 'app', 'DemoProgram.kt');
      mkdirSync(join(dir, 'com', 'app'), { recursive: true });
      writeFileSync(mine, '// mine');
      assert.throws(() => generate(dir), /DemoProgram\.kt/);
      assert.equal(readFileSync(mine, 'utf8'), '// mine');
      assert.ok(!existsSync(join(dir, 'com', 'app', 'DataIo.kt')));
    });
  });

  it('exposes renderVisitor as default export, as the Codama CLI expects', () => {
    assert.equal(lib.default, renderVisitor);
  });
});

describe('names and signers', () => {
  it('lets the caller say whether an account signs, even with extra signers', () => {
    const code = file(render({ instructions: [{ kind: 'instructionNode', identifier: 'store',
      accounts: [account('target', { isSigner: 'either' })],
      remainingAccounts: [{ kind: 'instructionRemainingAccountsNode', identifier: 'signers', isSigner: true, isOptional: true }],
    }] }), 'Store.kt');
    assert.match(code, /signers: List<SolanaPublicKey> = emptyList\(\),\n    targetIsSigner: Boolean = signers\.isEmpty\(\),/);
    assert.match(code, /AccountMeta\(target, isSigner = targetIsSigner,/);
  });

  it('writes the full name of a type hidden by a variant with the same name', () => {
    const files = render({ definedTypes: [
      defined('stake', struct(field('x', u8))),
      defined('state', { kind: 'enumTypeNode', size: u8, variants: [
        { kind: 'enumVariantTypeNode', identifier: 'stake', data: struct(field('value', link('stake'))) },
      ] }),
    ] });
    assert.match(file(files, 'State.kt'), /data class Stake\(val value: demo\.types\.Stake\)/);
    assert.match(file(files, 'State.kt'), /value = demo\.types\.Stake\.read\(r\)/);
  });
});

describe('refused instead of guessed', () => {
  const ix = (rest) => ({ instructions: [{ kind: 'instructionNode', identifier: 'go', ...rest }] });
  const refused = (program, reason) => assert.throws(() => render(program), new RegExp(`Unsupported Codama nodes:[^]*${reason}`));

  it('a list of extra accounts where only some sign', () => {
    refused(ix({ remainingAccounts: [{ kind: 'instructionRemainingAccountsNode', identifier: 'others', isSigner: 'either' }] }), 'may or may not sign');
  });

  it('an option inside an option', () => {
    const option = (item) => ({ kind: 'optionTypeNode', item, prefix: u8 });
    refused({ definedTypes: [defined('holder', struct(field('x', option(option(u8)))))] }, 'option directly inside');
  });

  it('a type that contains itself, and constants it cannot write', () => {
    refused({ definedTypes: [defined('loop', { kind: 'arrayTypeNode', item: link('loop'), count: { kind: 'prefixedCountNode', prefix: u8 } })] }, 'contains itself');
    refused({ definedTypes: [defined('holder', struct(field('x', u8, { defaultValue: { kind: 'payerValueNode' }, defaultValueStrategy: 'omitted' })))] }, 'constant payerValueNode');
  });

  it('constants that would not be written as the IDL says', () => {
    const bytes = (size, data) => [{ kind: 'bytesTypeNode', transforms: [{ kind: 'fixedSizeTransformNode', size }] }, { defaultValue: { kind: 'bytesValueNode', encoding: 'base16', data }, defaultValueStrategy: 'omitted' }];
    refused({ instructions: [{ kind: 'instructionNode', identifier: 'go', data: struct(field('tag', ...bytes(8, '01020304'))) }] }, 'bytes value of 4 bytes for a fixed size of 8');
    const version = field('version', u8, { defaultValue: { kind: 'integerValueNode', value: '7' }, defaultValueStrategy: 'omitted' });
    refused({ definedTypes: [defined('act', { kind: 'enumTypeNode', size: u8, variants: [{ kind: 'enumVariantTypeNode', identifier: 'go', data: struct(version, field('x', u8)) }] })] }, 'constant in an enum variant');
  });

  it('a constant that does not fit its type or its size', () => {
    const fixed = { kind: 'bytesTypeNode', transforms: [{ kind: 'fixedSizeTransformNode', size: 8 }] };
    const go = (type, defaultValue) => ({ instructions: [{ kind: 'instructionNode', identifier: 'go', data: struct(field('tag', type, { defaultValue, defaultValueStrategy: 'omitted' })) }] });
    refused(go({ kind: 'optionTypeNode', item: fixed, prefix: u8 }, { kind: 'bytesValueNode', encoding: 'base16', data: '01020304' }), 'bytes value of 4 bytes for a fixed size of 8');
    refused(go(u8, { kind: 'booleanValueNode', boolean: true }), 'constant booleanValueNode');
    refused(go({ kind: 'bytesTypeNode' }, { kind: 'stringValueNode', string: 'go' }), 'constant stringValueNode for a bytesTypeNode');
  });

  it('constants that get the same name', () => {
    const variants = ['a_b_c', 'a_bc'].map((identifier) => ({ kind: 'enumVariantTypeNode', identifier }));
    refused({ definedTypes: [defined('letters', { kind: 'enumTypeNode', size: u8, variants })] }, 'two constants named A_BC');
    const size = field('size', u8, { defaultValue: { kind: 'integerValueNode', value: '7' }, defaultValueStrategy: 'omitted' });
    refused({ accounts: [{ kind: 'accountNode', identifier: 'box', size: 1, data: struct(size) }] }, 'two constants named SIZE');
  });

  it('addresses it could compute wrong', () => {
    const publicKey = { kind: 'publicKeyTypeNode' };
    const other = { kind: 'programNode', identifier: 'other', publicKey: '11111111111111111111111111111111', version: '0.1.0' };
    const seed = (identifier, type) => ({ kind: 'variablePdaSeedNode', identifier, type });
    const pda = (identifier, seeds, rest = {}) => ({ kind: 'pdaNode', identifier, seeds, ...rest });
    const both = { ...root({ definedTypes: [defined('side', u8)] }), additionalPrograms: [{ ...other, definedTypes: [defined('side', publicKey)], pdas: [pda('book', [seed('side', link('side'))])] }] };
    assert.throws(() => createFromRoot(both).accept(getRenderMapVisitor({ packageName: 'demo' })), /PDA other\.book: its seeds use a type of the other program/);
    const itself = { kind: 'constantPdaSeedNode', type: publicKey, value: { kind: 'programIdValueNode' } };
    refused({ pdas: [pda('vault', [itself], { programId: 'SysvarRent111111111111111111111111111111111' })] }, 'PDA vault: a seed that is the program ID');
    render({ pdas: [pda('vault', [itself])] });
    // Here both programs are the same one.
    render({ pdas: [pda('vault', [itself], { programId: root({}).program.publicKey })] });
    refused({ pdas: [pda('vault', [seed('program_id', publicKey)])] }, 'seed named programId');
    refused({ instructions: [{ kind: 'instructionNode', identifier: 'go', accounts: [account('program_id')] }] }, 'account named programId');
  });

  it('names and addresses that are not names and addresses', () => {
    refused({ definedTypes: [defined('../../../../Escape', struct())] }, 'Escape');
    refused({ publicKey: '' }, 'address ""');
    // Base58 letters, but 24 bytes.
    refused({ publicKey: 'z'.repeat(32) }, 'address "zzz');
    refused({ definedTypes: [defined('string', struct())] }, 'named string');
    // Two names, but one file on Windows and Mac.
    refused({ definedTypes: [defined('foobar', struct()), defined('fooBar', struct())] }, 'two generated files');
    assert.throws(() => createFromRoot(root({})).accept(getRenderMapVisitor({ packageName: '../up' })), /not a Kotlin package name/);
    assert.throws(() => createFromRoot(root({})).accept(getRenderMapVisitor({ packageName: 'com.example.in.app' })), /not a Kotlin package name/);
  });
});

describe('cleaning up', () => {
  const generate = (dir, packageName, program = {}) => createFromRoot(root(program)).accept(renderVisitor(dir, { packageName }));

  it('leaves another client of the same program and empty folders alone', () => {
    inTempDir((dir) => {
      generate(dir, 'com.app.v2');
      mkdirSync(join(dir, 'com', 'app', 'screens'));
      generate(dir, 'com.app');
      assert.ok(existsSync(join(dir, 'com', 'app', 'v2', 'DemoProgram.kt')));
      assert.ok(existsSync(join(dir, 'com', 'app', 'screens')));
    });
  });

  it('recognizes its files after Git changed their line endings', () => {
    inTempDir((dir) => {
      generate(dir, 'com.app', { instructions: [{ kind: 'instructionNode', identifier: 'old' }] });
      const old = join(dir, 'com', 'app', 'instructions', 'Old.kt');
      writeFileSync(old, readFileSync(old, 'utf8').replaceAll('\n', '\r\n'));
      generate(dir, 'com.app');
      assert.ok(!existsSync(old));
    });
  });
});
