#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFromRoot, type RootNode } from 'codama';
import { renderVisitor } from './render.js';

function usage(): never {
  console.error(
    [
      'Usage:',
      '  codama-kotlin generate <idl.json> --out <dir> --package <kotlin.package> [--runtime-package <pkg>] [--no-emit-runtime]',
      '  codama-kotlin <idl.json> <outDir> <kotlin.package> [--runtime-package <pkg>]',
    ].join('\n'),
  );
  process.exit(1);
}

const rawArgs = process.argv.slice(2);
const args = rawArgs[0] === 'generate' ? rawArgs.slice(1) : rawArgs;

let idlPath: string | undefined;
let outDir: string | undefined;
let packageName: string | undefined;
let runtimePackage: string | undefined;
let emitRuntime = true;

const positional: string[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--out' || a === '-o') outDir = args[++i];
  else if (a === '--package' || a === '-p') packageName = args[++i];
  else if (a === '--runtime-package' || a === '-r') runtimePackage = args[++i];
  else if (a === '--no-emit-runtime') emitRuntime = false;
  else if (a === '--help' || a === '-h') usage();
  else positional.push(a);
}

idlPath = idlPath ?? positional[0];
outDir = outDir ?? positional[1];
packageName = packageName ?? positional[2];

if (!idlPath || !outDir || !packageName) {
  usage();
}

try {
  const root = JSON.parse(readFileSync(idlPath, 'utf8')) as RootNode;
  const codama = createFromRoot(root);
  const result = codama.accept(
    renderVisitor(outDir, {
      packageName,
      runtimePackage,
      emitRuntime,
    }),
  );
  const targetDir = join(outDir, ...packageName.split('.'));
  console.log(
    `Generated ${result.stats.files} Kotlin files for program "${result.programName}" (${result.stats.instructions} instructions, ${result.stats.accounts} accounts, ${result.stats.definedTypes} types, ${result.stats.errors} errors) into ${targetDir}`,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
