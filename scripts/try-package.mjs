// Installs the packed package in an empty project and follows the README there, as a new user would.
// Usage: node scripts/try-package.mjs [npm tag of Codama, "rc" by default]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tag = process.argv[2] ?? 'rc';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const app = mkdtempSync(join(tmpdir(), 'codama-kotlin-app-'));

function run(command, { cwd = app, fails = false } = {}) {
  // One line for the shell: on Windows, npm and npx are scripts.
  const { status, stdout, stderr } = spawnSync(command, { cwd, shell: true, encoding: 'utf8' });
  assert.equal(status !== 0, fails, `${command}\n${stdout}${stderr}`);
  return stdout + stderr;
}

const files = (dir) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => [join(f.parentPath, f.name).slice(dir.length), readFileSync(join(f.parentPath, f.name), 'utf8').replaceAll('\r\n', '\n')])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
const readme = readFileSync(join(repo, 'README.md'), 'utf8').replaceAll('\r\n', '\n');
const block = (language) => new RegExp(`\`\`\`${language}\n([^]*?)\`\`\``).exec(readme)[1];
const step = (text) => console.log(`ok  ${text}`);

try {
  console.log(`${process.platform}, Node ${process.version}, Codama @${tag}`);
  const packed = JSON.parse(spawnSync('npm pack --json --ignore-scripts --pack-destination "' + app + '"', { cwd: repo, shell: true, encoding: 'utf8' }).stdout);
  const { filename } = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  writeFileSync(join(app, 'package.json'), '{ "name": "app", "private": true, "type": "module" }');
  run(`npm install --no-audit --no-fund --save-dev ./${filename} codama@${tag} @codama/upgrade@${tag}`);
  mkdirSync(join(app, 'idl'));
  cpSync(join(repo, 'idl/token.json'), join(app, 'idl/token.json'));
  step('installs');

  run('npx codama-kotlin generate idl/token.json --out cli --package codama.generated.token');
  assert.deepEqual(files(join(app, 'cli/codama/generated/token')), files(join(repo, 'kotlin-demo/src/main/kotlin/codama/generated/token')));
  step('command line: same Kotlin as in the repository');

  cpSync(join(repo, 'idl/squads/squads_multisig_program.anchor.json'), join(app, 'idl/anchor.json'));
  assert.match(run('npx codama-kotlin generate idl/anchor.json --out anchor --package demo'), /36 instructions/);
  step('Anchor IDL, without converting it first');

  const old = { kind: 'rootNode', standard: 'codama', version: '1.5.0', additionalPrograms: [], program: {
    kind: 'programNode', name: 'counter', publicKey: '11111111111111111111111111111111', version: '1.0.0', docs: [],
    accounts: [], instructions: [], pdas: [], errors: [], definedTypes: [{ kind: 'definedTypeNode', name: 'point', docs: [], type: {
      kind: 'structTypeNode', fields: [{ kind: 'structFieldTypeNode', name: 'x', docs: [], type: { kind: 'numberTypeNode', format: 'u8', endian: 'le' } }] } }] } };
  writeFileSync(join(app, 'idl/old.json'), JSON.stringify(old));
  assert.match(run('npx codama-kotlin generate idl/old.json --out old --package demo', { fails: true }), /codama upgrade/);
  run('npx codama upgrade idl/old.json');
  run('npx codama-kotlin generate idl/old.json --out old --package demo');
  assert.match(files(join(app, 'old/demo/types'))[`${windows ? '\\' : '/'}Point.kt`], /val x: UByte/);
  step('Codama 1.x IDL: refused with the command that converts it, then accepted');

  // The TypeScript example of the README, checked and run as it is.
  const kotlin = join(app, 'app/src/main/kotlin');
  writeFileSync(join(app, 'example.ts'), block('ts'));
  run(`node "${join(repo, 'node_modules/typescript/bin/tsc')}" example.ts --module nodenext --strict --skipLibCheck --types node --typeRoots "${join(repo, 'node_modules/@types')}"`);
  run('node example.js');
  const fromReadme = files(kotlin);
  assert.ok(Object.keys(fromReadme).length > 30);
  step('TypeScript example of the README');

  rmSync(kotlin, { recursive: true });
  writeFileSync(join(app, 'codama.json'), block('json'));
  if (windows) {
    console.log('--  codama run: skipped, Codama itself fails on Windows (see the README)');
  } else {
    run('npx codama run kotlin');
    // Same client, but with its own DataIo.kt.
    assert.equal(Object.keys(files(kotlin)).length, Object.keys(fromReadme).length);
    step('codama run, with the codama.json of the README');
  }
} finally {
  rmSync(app, { recursive: true, force: true });
}
