import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFromRoot } from 'codama';
import * as lib from "../dist/index.js";
import { getRenderMapVisitor, renderVisitor } from '../dist/index.js';

const u8 = { kind: 'numberTypeNode', format: 'u8', endian: 'le' };
const link = (name) => ({ kind: 'definedTypeLinkNode', name });
const field = (name, type, rest = {}) => ({ kind: 'structFieldTypeNode', name, type, ...rest });
const struct = (...fields) => ({ kind: 'structTypeNode', fields });
const defined = (name, type) => ({ kind: 'definedTypeNode', name, type });
const account = (name, rest = {}) => ({ kind: 'instructionAccountNode', name, isWritable: false, isSigner: false, ...rest });

/** Codama 1.x leaves empty lists out of the JSON, so this root only has what a test gives it. */
const root = (program) => ({
  kind: 'rootNode', standard: 'codama', version: '1.8.0',
  program: { kind: 'programNode', name: 'demo', publicKey: '11111111111111111111111111111111', version: '0.1.0', ...program },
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
  it('accepts instructions without accounts or arguments keys', () => {
    assert.match(file(render({ instructions: [{ kind: 'instructionNode', name: 'ping' }] }), 'Ping.kt'), /emptyList\(\)/);
  });

  it('makes an account required when its default has no Kotlin equivalent', () => {
    const files = render({ instructions: [{ kind: 'instructionNode', name: 'pay', accounts: [
      account('payer', { isSigner: true, defaultValue: { kind: 'payerValueNode' } }),
      account('owner', { defaultValue: { kind: 'accountValueNode', name: 'payer' } }),
    ] }] });
    const code = file(files, 'Pay.kt');
    assert.match(code, /    payer: SolanaPublicKey,/);
    assert.match(code, /    owner: SolanaPublicKey = payer,/);
  });

  it('does not default an account to one declared after it', () => {
    const code = file(render({ instructions: [{ kind: 'instructionNode', name: 'pay', accounts: [
      account('first', { defaultValue: { kind: 'accountValueNode', name: 'second' } }),
      account('second', { defaultValue: { kind: 'publicKeyValueNode', publicKey: '11111111111111111111111111111111' } }),
    ] }] }), 'Pay.kt');
    assert.match(code, /    first: SolanaPublicKey,/);
  });

  it('supports tuples, in structs and in enum variants', () => {
    const files = render({ definedTypes: [
      defined('pair', { kind: 'tupleTypeNode', items: [u8, { kind: 'publicKeyTypeNode' }] }),
      defined('state', { kind: 'enumTypeNode', size: u8, variants: [
        { kind: 'enumEmptyVariantTypeNode', name: 'empty' },
        { kind: 'enumTupleVariantTypeNode', name: 'ready', tuple: { kind: 'tupleTypeNode', items: [link('pair')] } },
      ] }),
    ] });
    assert.match(file(files, 'Pair.kt'), /val field0: UByte,\n    val field1: SolanaPublicKey,/);
    assert.match(file(files, 'State.kt'), /data class Ready\(val field0: Pair\) : State\(\)/);
  });

  it('replaces type aliases by the type they stand for', () => {
    const files = render({ definedTypes: [
      defined('keys', { kind: 'arrayTypeNode', item: { kind: 'tupleTypeNode', items: [u8] }, count: { kind: 'prefixedCountNode', prefix: { ...u8, format: 'shortU16' } } }),
      defined('holder', struct(field('keys', link('keys')))),
    ] });
    assert.match(file(files, 'Holder.kt'), /val keys: List<KeysItem>,/);
    assert.match(file(files, 'Holder.kt'), /w\.shortU16\(w\.fits\(keys\.size, 65535\)\.toUShort\(\)\)/);
    assert.ok(![...files.keys()].some((p) => p.endsWith('Keys.kt')));
  });
});

describe('never wrong bytes in silence', () => {
  const be16 = { kind: 'numberTypeNode', format: 'u16', endian: 'be' };

  it('honours big-endian prefixes and enum tags when reading and writing', () => {
    const files = render({ definedTypes: [
      defined('plain', { kind: 'enumTypeNode', size: be16, variants: [{ kind: 'enumEmptyVariantTypeNode', name: 'a' }] }),
      defined('rich', { kind: 'enumTypeNode', size: be16, variants: [{ kind: 'enumStructVariantTypeNode', name: 'a', struct: struct(field('x', u8)) }] }),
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
    const pda = (type, value) => render({ pdas: [{ kind: 'pdaNode', name: 'vault', seeds: [{ kind: 'constantPdaSeedNode', type, value }] }] });
    const sized = (type, prefix) => ({ kind: 'sizePrefixTypeNode', type, prefix });
    const fixed = (type, size) => ({ kind: 'fixedSizeTypeNode', type, size });
    const string = { kind: 'stringTypeNode', encoding: 'utf8' };
    const bytes = { kind: 'bytesTypeNode' };
    const word = { kind: 'stringValueNode', string: 'vault' };
    const four = { kind: 'bytesValueNode', encoding: 'base16', data: 'deadbeef' };
    const code = (type, value) => file(pda(type, value), 'VaultPda.kt');

    assert.match(code(sized(string, be16), word), /val (v\d+) = "vault"\.encodeToByteArray\(\); w\.u16\(w\.fits\(\1\.size, 65535\)\.toUShort\(\), bigEndian = true\); w\.bytes\(\1\)/);
    assert.match(code(sized({ kind: 'publicKeyTypeNode' }, u8), { kind: 'programIdValueNode' }), /w\.bytes\(programId\.bytes\)[^\n]* w\.u8\(/);
    assert.match(code(fixed(bytes, 4), four), /        hex\("deadbeef"\),/);
    // Shorter or longer than its type: it would have to be padded or cut.
    for (const size of [3, 5]) assert.throws(() => pda(fixed(bytes, size), four), /constant PDA seed fixedSizeTypeNode = bytesValueNode/);
    assert.throws(() => pda(sized(fixed(bytes, 5), u8), four), /constant PDA seed sizePrefixTypeNode = bytesValueNode/);
    assert.throws(() => pda(fixed(string, 32), word), /constant PDA seed fixedSizeTypeNode = stringValueNode/);
    assert.throws(() => pda({ kind: 'sentinelTypeNode', type: bytes, sentinel: four }, four), /constant PDA seed sentinelTypeNode = bytesValueNode/);
    assert.throws(() => pda(u8, four), /constant PDA seed numberTypeNode = bytesValueNode/);
  });

  it('uses custom discriminators of enums with data, refuses them on plain enums', () => {
    const rich = file(render({ definedTypes: [defined('rich', { kind: 'enumTypeNode', size: u8, variants: [
      { kind: 'enumEmptyVariantTypeNode', name: 'none', discriminator: 4 },
      { kind: 'enumStructVariantTypeNode', name: 'some', discriminator: 9, struct: struct(field('x', u8)) },
    ] })] }), 'Rich.kt');
    assert.match(rich, /w\.u8\(4u\)/);
    assert.match(rich, /9 -> Some/);
    assert.throws(() => render({ definedTypes: [defined('plain', { kind: 'enumTypeNode', size: u8, variants: [{ kind: 'enumEmptyVariantTypeNode', name: 'a', discriminator: 5 }] })] }), /Unsupported Codama nodes:[^]*discriminator/);
  });

  it('reports unknown linked types, clashing names and unusable constants instead of crashing', () => {
    assert.throws(() => render({ definedTypes: [defined('holder', struct(field('x', link('missing'))))] }), /Unsupported Codama nodes:[^]*missing/);
    assert.throws(() => render({ instructions: [{ kind: 'instructionNode', name: 'go', accounts: [account('programId')] }] }), /Unsupported Codama nodes:[^]*programId/);
    assert.throws(() => render({ instructions: [{ kind: 'instructionNode', name: 'go', arguments: [
      { kind: 'instructionArgumentNode', name: 'x', type: u8, defaultValue: { kind: 'payerValueNode' }, defaultValueStrategy: 'omitted' },
    ] }] }), /Unsupported Codama nodes:[^]*go\.x/);
  });

  it('checks an omitted number field of an account by value', () => {
    const code = file(render({ accounts: [{ kind: 'accountNode', name: 'table', data: struct(
      field('kind', u8, { defaultValue: { kind: 'numberValueNode', number: 1 }, defaultValueStrategy: 'omitted' }),
      field('x', u8),
    ) }] }), 'Table.kt');
    assert.match(code, /val KIND: UByte get\(\) = 1u/);
    assert.match(code, /require\(r\.u8\(\) == KIND\)/);
  });

  it('escapes $ in strings and comment marks in docs', () => {
    const files = render({
      errors: [{ kind: 'errorNode', name: 'tooPoor', code: 1, message: 'needs $amount "now"', docs: ['see /* here */'] }],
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
      generate(dir, { instructions: [{ kind: 'instructionNode', name: 'old' }] });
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
    const code = file(render({ instructions: [{ kind: 'instructionNode', name: 'store',
      accounts: [account('target', { isSigner: 'either' })],
      remainingAccounts: [{ kind: 'instructionRemainingAccountsNode', isSigner: true, isOptional: true, value: { kind: 'argumentValueNode', name: 'signers' } }],
    }] }), 'Store.kt');
    assert.match(code, /signers: List<SolanaPublicKey> = emptyList\(\),\n    targetIsSigner: Boolean = signers\.isEmpty\(\),/);
    assert.match(code, /AccountMeta\(target, isSigner = targetIsSigner,/);
  });

  it('writes the full name of a type hidden by a variant with the same name', () => {
    const files = render({ definedTypes: [
      defined('stake', struct(field('x', u8))),
      defined('state', { kind: 'enumTypeNode', size: u8, variants: [
        { kind: 'enumStructVariantTypeNode', name: 'stake', struct: struct(field('value', link('stake'))) },
      ] }),
    ] });
    assert.match(file(files, 'State.kt'), /data class Stake\(val value: demo\.types\.Stake\)/);
    assert.match(file(files, 'State.kt'), /value = demo\.types\.Stake\.read\(r\)/);
  });
});

describe('refused instead of guessed', () => {
  const ix = (rest) => ({ instructions: [{ kind: 'instructionNode', name: 'go', ...rest }] });
  const refused = (program, reason) => assert.throws(() => render(program), new RegExp(`Unsupported Codama nodes:[^]*${reason}`));

  it('a list of extra accounts where only some sign', () => {
    refused(ix({ remainingAccounts: [{ kind: 'instructionRemainingAccountsNode', isSigner: 'either', value: { kind: 'argumentValueNode', name: 'others' } }] }), 'may or may not sign');
  });

  it('an option inside an option', () => {
    const option = (item) => ({ kind: 'optionTypeNode', item, prefix: u8 });
    refused({ definedTypes: [defined('holder', struct(field('x', option(option(u8)))))] }, 'option directly inside');
  });

  it('a type that contains itself, and constants it cannot write', () => {
    refused({ definedTypes: [defined('loop', { kind: 'arrayTypeNode', item: link('loop'), count: { kind: 'prefixedCountNode', prefix: u8 } })] }, 'contains itself');
    refused({ definedTypes: [defined('holder', struct(field('x', u8, { defaultValue: { kind: 'payerValueNode' }, defaultValueStrategy: 'omitted' })))] }, 'constant payerValueNode');
    refused(ix({ arguments: [{ kind: 'instructionArgumentNode', name: 'x', type: { ...u8, format: 'u64' }, defaultValue: { kind: 'numberValueNode', number: 2 ** 60 } }] }), 'too big to be exact');
  });

  it('names and addresses that are not names and addresses', () => {
    refused({ definedTypes: [defined('../../../../Escape', struct())] }, 'Escape');
    refused({ publicKey: '' }, 'address ""');
    refused({ definedTypes: [defined('string', struct())] }, 'named string');
    refused({ definedTypes: [defined('foo', struct()), defined('Foo', struct())] }, 'two generated files');
    assert.throws(() => createFromRoot(root({})).accept(getRenderMapVisitor({ packageName: '../up' })), /not a Kotlin package name/);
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
      generate(dir, 'com.app', { instructions: [{ kind: 'instructionNode', name: 'old' }] });
      const old = join(dir, 'com', 'app', 'instructions', 'Old.kt');
      writeFileSync(old, readFileSync(old, 'utf8').replaceAll('\n', '\r\n'));
      generate(dir, 'com.app');
      assert.ok(!existsSync(old));
    });
  });
});
