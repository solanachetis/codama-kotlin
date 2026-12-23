// Regenerates the Kotlin test clients of the programs in idl/programs. They share one DataIo.kt.
import { readFileSync } from 'node:fs';
import { createFromRoot } from 'codama';
import { renderVisitor } from '../dist/index.js';

const IDLS = ['system', 'stake', 'address-lookup-table', 'compute-budget', 'memo', 'loader-v3', 'associated-token-account', 'config'];
IDLS.forEach((idl, i) => {
  const root = JSON.parse(readFileSync(new URL(`../idl/programs/${idl}.json`, import.meta.url), 'utf8'));
  createFromRoot(root).accept(renderVisitor('kotlin-demo/src/test/kotlin', {
    packageName: `codama.generated.programs.${idl.replaceAll('-', '')}`,
    runtimePackage: 'codama.generated.programs.runtime',
    emitRuntime: i === 0,
  }));
});
console.log(`Generated ${IDLS.length} program clients`);
