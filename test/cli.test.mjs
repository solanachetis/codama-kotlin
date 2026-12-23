import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upgradeFromJson } from '@codama/upgrade';

const u8 = { kind: 'numberTypeNode', format: 'u8', endian: 'le' };
const V1 = JSON.stringify({
  kind: 'rootNode', standard: 'codama', version: '1.8.0',
  program: {
    kind: 'programNode', name: 'demo', publicKey: '11111111111111111111111111111111', version: '0.1.0',
    instructions: [{ kind: 'instructionNode', name: 'ping', arguments: [{ kind: 'instructionArgumentNode', name: 'count', type: u8 }] }],
  },
});

/** Runs the command on an IDL and gives what it printed and the files it wrote. */
function generate(json) {
  const dir = mkdtempSync(join(tmpdir(), 'codama-kotlin-'));
  try {
    writeFileSync(join(dir, 'idl.json'), json);
    const args = ['dist/cli.js', 'generate', join(dir, 'idl.json'), '--out', join(dir, 'out'), '--package', 'com.app'];
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' });
    const files = status === 0 ? readdirSync(join(dir, 'out'), { recursive: true }).map((path) => path.replaceAll('\\', '/')) : [];
    return { status, stdout, stderr, files };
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

  it('refuses what is not a Codama IDL', () => {
    for (const json of [readFileSync('idl/squads/squads_multisig_program.anchor.json', 'utf8'), 'null']) {
      const { status, stderr } = generate(json);
      assert.equal(status, 2);
      assert.match(stderr, /Expected a Codama rootNode/);
    }
  });
});
