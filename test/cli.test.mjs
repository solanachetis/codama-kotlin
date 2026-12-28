import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upgradeFromJson } from '@codama/upgrade';
import { readIdl } from '../dist/index.js';

const u8 = { kind: 'numberTypeNode', format: 'u8', endian: 'le' };
const V1 = JSON.stringify({
  kind: 'rootNode', standard: 'codama', version: '1.8.0',
  program: {
    kind: 'programNode', name: 'demo', publicKey: '11111111111111111111111111111111', version: '0.1.0',
    instructions: [{ kind: 'instructionNode', name: 'ping', arguments: [{ kind: 'instructionArgumentNode', name: 'count', type: u8 }] }],
  },
});

const ADDRESS = 'Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS';
const anchorHash = (text) => [...createHash('sha256').update(text).digest().subarray(0, 8)];
const FIELDS = (key) => [{ name: 'authority', type: key }, { name: 'count', type: 'u64' }];
/** One made-up program, as Anchor 0.29 and as Anchor 0.30 describe it. */
const LEGACY = {
  version: '0.1.0', name: 'counter', metadata: { address: ADDRESS },
  instructions: [{ name: 'setCount', args: [{ name: 'count', type: 'u64' }], accounts: [
    { name: 'counter', isMut: true, isSigner: false }, { name: 'authority', isMut: false, isSigner: true }] }],
  accounts: [{ name: 'Counter', type: { kind: 'struct', fields: FIELDS('publicKey') } }],
  errors: [{ code: 6000, name: 'TooBig', msg: 'Too big' }],
};
const ANCHOR = {
  address: ADDRESS, metadata: { name: 'counter', version: '0.1.0', spec: '0.1.0' },
  instructions: [{ name: 'set_count', discriminator: anchorHash('global:set_count'), args: [{ name: 'count', type: 'u64' }],
    accounts: [{ name: 'counter', writable: true }, { name: 'authority', signer: true }] }],
  accounts: [{ name: 'Counter', discriminator: anchorHash('account:Counter') }],
  errors: [{ code: 6000, name: 'TooBig', msg: 'Too big' }],
  types: [{ name: 'Counter', type: { kind: 'struct', fields: FIELDS('pubkey') } }],
};

const use = (name, ...generics) => ({ defined: { name, generics } });
const generic = (name, parameters, fields) => ({ name, generics: parameters, type: { kind: 'struct', fields } });
const T = { kind: 'type', name: 'T' }, U = { kind: 'type', name: 'U' }, N = { kind: 'const', name: 'N', type: 'usize' };
const GENERICS = [
  generic('Inner', [T, U], [{ name: 'a', type: { generic: 'T' } }, { name: 'b', type: { generic: 'U' } }]),
  generic('Outer', [T, U], [{ name: 'in', type: use('Inner', { kind: 'type', type: { generic: 'U' } }, { kind: 'type', type: 'u64' }) }]),
  generic('Buffer', [N], [{ name: 'data', type: { array: ['u8', { generic: 'N' }] } }]),
  generic('Wrapper', [N], [{ name: 'buffer', type: use('Buffer', { kind: 'type', type: { generic: 'N' } }) }]),
];
const program = (args, types = [], accounts = []) => ({
  ...ANCHOR, types: [...ANCHOR.types, ...types],
  instructions: [{ name: 'go', discriminator: [1, 2, 3, 4, 5, 6, 7, 8], args, accounts }],
});

const zeroCopy = (type, kind = 'c') => program([], [
  { name: 'Zero', serialization: 'bytemuckunsafe', repr: { kind, packed: true }, type: { kind: 'struct', fields: [{ name: 'x', type }] } },
  { name: 'Mode', repr: { kind: 'c' }, type: { kind: 'enum', variants: [{ name: 'On' }, { name: 'Off' }] } },
]);

/** Runs the command on an IDL and gives what it printed and the files it wrote. */
function generate(json) {
  const dir = mkdtempSync(join(tmpdir(), 'codama-kotlin-'));
  try {
    writeFileSync(join(dir, 'idl.json'), json);
    const args = ['dist/cli.js', 'generate', join(dir, 'idl.json'), '--out', join(dir, 'out'), '--package', 'com.app'];
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' });
    const files = status === 0 ? readdirSync(join(dir, 'out'), { recursive: true }).map((path) => path.replaceAll('\\', '/')) : [];
    const content = Object.fromEntries(files.map((path) => [path, join(dir, 'out', path)])
      .filter(([, path]) => statSync(path).isFile()).map(([name, path]) => [name, readFileSync(path, 'utf8')]));
    return { status, stdout, stderr, files, content };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('the command', () => {
  it('reads a Codama 2 IDL', () => {
    const { status, stdout, files } = generate(readFileSync('idl/token.json', 'utf8'));
    assert.equal(status, 0);
    assert.match(stdout, /^Generated 39 Kotlin files for program "token"/);
    assert.ok(files.includes('com/app/instructions/TransferChecked.kt'));
  });

  it('says how to convert a Codama 1 IDL, which then works', () => {
    const before = generate(V1);
    assert.equal(before.status, 2);
    assert.match(before.stderr, /reads Codama 2 IDLs, not Codama 1\.8\.0\. Convert this one first: npx codama upgrade <idl\.json>/);

    const after = generate(JSON.stringify(upgradeFromJson(V1)));
    assert.equal(after.status, 0, after.stderr);
    assert.ok(after.files.includes('com/app/instructions/Ping.kt'));
  });

  it('reads a real Anchor IDL (Squads, before Anchor 0.30)', () => {
    const { status, stdout, stderr, files } = generate(readFileSync('idl/squads/squads_multisig_program.anchor.json', 'utf8'));
    assert.equal(status, 0, stderr);
    assert.match(stdout, /for program "squadsMultisigProgram" \(36 instructions, 9 accounts/);
    assert.ok(files.includes('com/app/instructions/ProposalApprove.kt'));
  });

  it('writes the same Kotlin for a program in both Anchor formats', () => {
    const before = generate(JSON.stringify(LEGACY));
    const after = generate(JSON.stringify(ANCHOR));
    assert.equal(before.status, 0, before.stderr);
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual(after.content, before.content);

    const instruction = after.content['com/app/instructions/SetCount.kt'];
    // authority signs, counter is written: this is what a wrong reading of the format would lose.
    assert.match(instruction, /AccountMeta\(authority, isSigner = true, isWritable = false\)/);
    assert.match(instruction, /AccountMeta\(counter, isSigner = false, isWritable = true\)/);
    assert.match(after.content['com/app/CounterProgram.kt'], new RegExp(ADDRESS));
  });

  it('refuses an Anchor IDL that would be read wrong', () => {
    const { spec, ...noSpec } = ANCHOR.metadata;
    const { address, ...noAddress } = ANCHOR;
    const layout = (serialization, repr) => ({ ...ANCHOR, types: [{ ...ANCHOR.types[0], serialization, repr }] });
    const cases = [
      [{ ...ANCHOR, metadata: noSpec }, /"metadata\.spec" is missing/],
      [{ ...LEGACY, metadata: { ...LEGACY.metadata, spec: '0.1.0', name: 'counter' }, address: ADDRESS }, /"isMut", which "spec 0\.1\.0" does not have/],
      [{ ...noAddress, metadata: noSpec }, /"metadata\.spec" is missing/],
      [{ ...ANCHOR, metadata: { ...ANCHOR.metadata, spec: '0.2.0' } }, /spec 0\.1\.0, not "0\.2\.0"/],
      [{ ...LEGACY, address: ADDRESS }, /"metadata\.spec" is missing/],
      [{ ...LEGACY, instructions: [{ ...LEGACY.instructions[0], discriminator: [1] }] }, /"metadata\.spec" is missing/],
      [{ ...LEGACY, instructions: [{ ...LEGACY.instructions[0], accounts: [{ name: 'a', signer: true }] }] }, /has an account with "signer"/],
      [{ ...LEGACY, instructions: [{ ...LEGACY.instructions[0], accounts: [{ name: 'g', accounts: [{ name: 'a', writable: true }] }] }] }, /has an account with "writable"/],
      [program([], [], [{ name: 'a', isOptional: true }]), /"isOptional", which "spec 0\.1\.0" does not have/],
      [{ ...ANCHOR, accounts: [{ name: 'Counter' }] }, /"Counter" has no "discriminator"/],
      [program([], [{ name: 'state::Foo', type: { kind: 'struct' } }]), /rename it everywhere/],
      [{ ...LEGACY, instructions: [{ ...LEGACY.instructions[0], args: [{ name: 'x', type: { defined: 'state::Foo' } }] }] }, /rename it everywhere/],
      [zeroCopy('string'), /field of type "string"/],
      [zeroCopy({ option: 'u64' }), /an option or a list/],
      [zeroCopy({ vec: 'u64' }), /an option or a list/],
      [zeroCopy({ defined: { name: 'Mode' } }), /does not show the size of the enum "Mode"/],
      [zeroCopy({ defined: { name: 'Zero' } }), /"Zero" contains itself/],
      [zeroCopy('bool', 'rust'), /"Zero" is not packed as repr\(C, packed\)/],
      [noAddress, /needs "metadata\.name" and "address"/],
      [{ ...LEGACY, metadata: undefined }, /does not say the address of the program/],
      [{ ...LEGACY, metadata: { ...LEGACY.metadata, origin: 'shank' } }, /not by "shank"/],
      [layout({ custom: 'mine' }), /serialization of the type "Counter" is \{"custom":"mine"\}/],
      [layout('bytemuckunsafe', { kind: 'c' }), /may have padding/],
      [{ ...ANCHOR, types: [] }, /Cannot convert this Anchor IDL/],
      [program([{ name: 'x', type: { defined: { name: 'Counter' } } }]), /"Counter" is an account or an event that is also used as a type/],
      [program([{ name: 'x', type: use('Buffer', { kind: 'const', value: '4 * 2' }) }], GENERICS), /"4 \* 2" is not a plain number/],
      [{ ...ANCHOR, types: [
        { name: 'Counter', serialization: 'bytemuckunsafe', repr: { kind: 'c', packed: true }, type: { kind: 'struct', fields: [{ name: 'in', type: { defined: { name: 'Inner' } } }] } },
        { name: 'Inner', repr: { kind: 'c' }, type: { kind: 'struct', fields: [{ name: 'a', type: 'u8' }, { name: 'b', type: 'u64' }] } },
      ] }, /"Inner" is not packed/],
    ];
    for (const [idl, message] of cases) {
      const { status, stderr } = generate(JSON.stringify(idl));
      assert.equal(status, 2, String(message));
      assert.match(stderr, message);
    }
    for (const idl of [layout('bytemuck', { kind: 'c' }), layout('bytemuckunsafe', { kind: 'transparent' }), layout('bytemuckunsafe', { kind: 'c', packed: true })]) {
      const { status, stderr } = generate(JSON.stringify(idl));
      assert.equal(status, 0, stderr);
    }
  });

  it('keeps the generics of nested Anchor types apart', () => {
    const { status, stderr, content } = generate(JSON.stringify(program([
      { name: 'pair', type: use('Outer', { kind: 'type', type: 'u8' }, { kind: 'type', type: 'u16' }) },
      { name: 'bytes', type: use('Wrapper', { kind: 'const', value: '32' }) },
    ], GENERICS)));
    assert.equal(status, 0, stderr);
    const all = Object.values(content).join('\n');
    assert.match(all, /val a: UShort,\s+val b: ULong,/);
    assert.match(all, /size == 32/);
  });

  it('reads generic types in what an Anchor instruction returns and in constants', () => {
    const idl = program([], GENERICS);
    idl.constants = [{ name: 'SEED', type: use('Buffer', { kind: 'const', value: '4' }), value: '[1, 2, 3, 4]' }];
    idl.instructions[0].returns = { vec: use('Buffer', { kind: 'const', value: '4' }) };
    const { status, stderr } = generate(JSON.stringify(idl));
    assert.equal(status, 0, stderr);
  });

  it('leaves the choice when the order of the bytes of a seed is unknown', () => {
    const pda = (path) => ({ seeds: [{ kind: 'arg', path }] });
    const { status, stderr, files, content } = generate(JSON.stringify(program(
      [{ name: 'index', type: 'u16' }, { name: 'bump', type: 'u8' }], [],
      [{ name: 'config', pda: pda('index') }, { name: 'vault', pda: pda('bump') }],
    )));
    assert.equal(status, 0, stderr);
    assert.ok(!files.includes('com/app/pdas/ConfigPda.kt'));
    assert.ok(files.includes('com/app/pdas/VaultPda.kt'));
    assert.match(content['com/app/instructions/Go.kt'], /suspend fun goInstructionAsync\(\s+config: SolanaPublicKey,/);
  });

  it('finds the numbers that are inside the type of a seed', () => {
    const types = [
      { name: 'Id', type: { kind: 'type', alias: 'u64' } },
      { name: 'Key', type: { kind: 'struct', fields: [{ name: 'id', type: { defined: { name: 'Id' } } }] } },
      { name: 'Small', type: { kind: 'type', alias: 'u8' } },
    ];
    const pda = { seeds: [{ kind: 'arg', path: 'x' }] };
    const pdaFile = (type) => {
      const { status, stderr, files } = generate(JSON.stringify(program([{ name: 'x', type }], types, [{ name: 'config', pda }])));
      assert.equal(status, 0, stderr);
      return files.includes('com/app/pdas/ConfigPda.kt');
    };
    for (const type of [{ defined: { name: 'Id' } }, { defined: { name: 'Key' } }, { array: ['u16', 2] }, { option: 'u64' }]) {
      assert.equal(pdaFile(type), false, JSON.stringify(type));
    }
    for (const type of [{ defined: { name: 'Small' } }, { array: ['u8', 32] }, 'pubkey', 'string']) {
      assert.equal(pdaFile(type), true, JSON.stringify(type));
    }
  });

  it('leaves the choice for a number that is a constant seed of an older Anchor IDL', () => {
    for (const [type, expected] of [['u16', false], ['u8', true]]) {
      const accounts = [{ name: 'config', isMut: false, isSigner: false, pda: { seeds: [{ kind: 'const', type, value: 5 }] } }];
      const { status, stderr, files } = generate(JSON.stringify({ ...LEGACY, instructions: [{ name: 'go', args: [], accounts }] }));
      assert.equal(status, 0, stderr);
      assert.equal(files.includes('com/app/pdas/ConfigPda.kt'), expected);
    }
  });

  it('keeps an address when another program has an unsure one of the same name', () => {
    const idl = program([{ name: 'id', type: 'u64' }], [], [
      { name: 'config', pda: { seeds: [{ kind: 'arg', path: 'id' }], program: { kind: 'const', value: Array(32).fill(7) } } }]);
    idl.instructions.unshift({ name: 'first', discriminator: [9], args: [], accounts: [
      { name: 'config', pda: { seeds: [{ kind: 'const', value: [99] }] } }] });
    const { status, stderr, content } = generate(JSON.stringify(idl));
    assert.equal(status, 0, stderr);
    assert.match(content['com/app/instructions/First.kt'], /findConfigPda\(/);
    assert.doesNotMatch(content['com/app/instructions/Go.kt'], /findConfigPda/);
  });

  it('keeps the default program of an address when the IDL names its own program', () => {
    const root = readIdl(JSON.stringify(program([], [], [
      { name: 'mint' }, { name: 'metadata', pda: { seeds: [{ kind: 'account', path: 'mint' }] } }])));
    const value = root.program.instructions[0].accounts[1].defaultValue;
    assert.equal(value.pda.kind, 'pdaLinkNode');
    const other = '11111111111111111111111111111111';
    const cases = [
      [{ kind: 'programIdValueNode' }, true],
      [{ kind: 'publicKeyValueNode', publicKey: ADDRESS }, true],
      [{ kind: 'publicKeyValueNode', publicKey: other }, false],
    ];
    for (const [programId, hasDefault] of cases) {
      const text = JSON.stringify(root, (key, node) => (node?.kind === 'pdaValueNode' ? { ...node, programId } : node));
      const { status, stderr, content } = generate(text);
      assert.equal(status, 0, stderr);
      assert.equal(/programId: SolanaPublicKey = /.test(content['com/app/pdas/MetadataPda.kt']), hasDefault, JSON.stringify(programId));
    }
  });

  it('does not choose an address that the Anchor IDL leaves open', () => {
    const seed = (path) => ({ kind: 'account', path });
    const { status, stderr, content } = generate(JSON.stringify(program([], [], [
      { name: 'mint' }, { name: 'token_program' }, { name: 'metadata_program' },
      { name: 'system_program', address: '11111111111111111111111111111111' },
      { name: 'metadata', pda: { seeds: [seed('mint')], program: seed('metadata_program') } },
      { name: 'twice', pda: { seeds: [seed('mint'), seed('mint')] } },
    ])));
    assert.equal(status, 0, stderr);
    const instruction = content['com/app/instructions/Go.kt'];
    assert.match(instruction, /tokenProgram: SolanaPublicKey,/);
    assert.match(instruction, /systemProgram: SolanaPublicKey = /);
    assert.match(instruction, /twice: SolanaPublicKey,/);
    // The address belongs to the program that the transaction gives, not to this one.
    assert.match(content['com/app/pdas/MetadataPda.kt'], /programId: SolanaPublicKey,/);
    assert.match(instruction, /findMetadataPda\(.*programId = metadataProgram\)/);
  });

  it('refuses what is not an IDL', () => {
    for (const json of ['null', '[]', '{}', '"text"', '{"kind":"programNode","instructions":[]}', '{"instructions":[]}']) {
      const { status, stderr } = generate(json);
      assert.equal(status, 2, json);
      assert.match(stderr, /Expected a Codama 2 IDL \(a rootNode\) or an Anchor IDL/);
    }
    const { status, stderr } = generate('{ not json');
    assert.equal(status, 2);
    assert.match(stderr, /The IDL is not valid JSON/);
  });
});
