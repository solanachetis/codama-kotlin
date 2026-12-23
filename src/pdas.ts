import type { RenderContext } from './context.js';
import { idlKind } from './fromV2.js';
import { fileHeader, ident, kdoc, ktString, pascal } from './naming.js';
import { bytesHex, ktType, valueLiteral, writeStmts } from './types.js';

interface SeedParam {
  name: string;
  rawName: string;
  kt: string;
  docs?: readonly string[];
}

/** The kind of type each constant value is written with. */
const SEED_TYPES: Record<string, string> = {
  programIdValueNode: 'publicKeyTypeNode',
  publicKeyValueNode: 'publicKeyTypeNode',
  stringValueNode: 'stringTypeNode',
  bytesValueNode: 'bytesTypeNode',
  numberValueNode: 'numberTypeNode',
};

/** The bytes of a constant seed, or null when Kotlin cannot write them as its type says. */
function constantSeedBytes(ctx: RenderContext, { type, value }: any): string | null {
  let inner = type;
  while (inner.kind === 'sizePrefixTypeNode' || inner.kind === 'fixedSizeTypeNode') {
    // Another size would mean cutting or padding the value.
    const fits = value.kind === 'bytesValueNode' && inner.type.kind === 'bytesTypeNode' && bytesHex(value)?.length === 2 * inner.size;
    if (inner.kind === 'fixedSizeTypeNode' && !fits) return null;
    inner = inner.type;
  }
  if (inner.kind !== SEED_TYPES[value.kind]) return null;
  const literal = value.kind === 'programIdValueNode' ? 'programId' : valueLiteral(ctx, value, inner);
  if (literal === null) return null;
  // The size in front of a value is part of the seed too.
  if (type.kind === 'sizePrefixTypeNode' || value.kind === 'numberValueNode') {
    return `DataWriter().also { w -> ${writeStmts(ctx, type, literal, '').join('; ')} }.toByteArray()`;
  }

  if (value.kind === 'stringValueNode') return (type.encoding || 'utf8') === 'utf8' ? `${literal}.encodeToByteArray()` : null;
  if (value.kind !== 'bytesValueNode') return `${literal}.bytes`;
  if (value.encoding === 'utf8') return `${ktString(value.data)}.encodeToByteArray()`;
  // Anchor seeds arrive as encoded bytes, but they are nearly always words: keep them readable.
  const text = Buffer.from(bytesHex(value)!, 'hex').toString('latin1');
  return /^[\x20-\x7e]+$/.test(text) ? `${ktString(text)}.encodeToByteArray()` : literal;
}

function seedBytes(ctx: RenderContext, seed: any, params: SeedParam[]): string {
  if (seed.kind === 'constantPdaSeedNode') {
    const bytes = constantSeedBytes(ctx, seed);
    if (bytes === null) ctx.unsupported.push(`constant PDA seed ${idlKind(seed.type)} = ${idlKind(seed.value)}`);
    return bytes ?? 'TODO()';
  }
  if (seed.kind !== 'variablePdaSeedNode') {
    ctx.unsupported.push(`PDA seed ${seed.kind}`);
    return 'TODO()';
  }
  const n = ident(seed.name);
  const { type } = seed;
  if (type.kind === 'publicKeyTypeNode') {
    params.push({ name: n, rawName: seed.name, kt: 'SolanaPublicKey', docs: seed.docs });
    return `${n}.bytes`;
  }
  if (type.kind === 'stringTypeNode' && (type.encoding || 'utf8') === 'utf8') {
    // A string seed is its raw UTF-8 bytes, no length prefix.
    params.push({ name: n, rawName: seed.name, kt: 'String', docs: seed.docs });
    return `${n}.encodeToByteArray()`;
  }
  if (type.kind === 'bytesTypeNode') {
    params.push({ name: n, rawName: seed.name, kt: 'ByteArray', docs: seed.docs });
    return n;
  }
  // Anything else (numbers, structs...) is written with its own encoding.
  const kt = ktType(ctx, type, pascal(seed.name));
  params.push({ name: n, rawName: seed.name, kt, docs: seed.docs });
  return `DataWriter().also { w -> ${writeStmts(ctx, type, n, pascal(seed.name)).join('; ')} }.toByteArray()`;
}

export function renderPdas(ctx: RenderContext, files: Map<string, string>, relPath: (sub: string, file: string) => string): void {
  const pdaPrograms = [ctx.program, ...ctx.additionalPrograms];
  const ownNames = new Set(ctx.program.pdas.map((pda) => pda.name));
  ctx.shadowed = new Set([ctx.programObject]);
  for (const p of pdaPrograms) {
    const defaultProgramId = p === ctx.program ? `${ctx.programObject}.PROGRAM_ID` : `SolanaPublicKey.from("${p.publicKey}")`;
    for (const pda of p.pdas || []) {
      const params: SeedParam[] = [];
      const seeds = (pda.seeds || []).map((s: any) => seedBytes(ctx, s, params));
      const programId = pda.programId ? `SolanaPublicKey.from("${pda.programId}")` : defaultProgramId;
      const paramDocs = params
        .filter((q) => q.docs && q.docs.length)
        .map((q) => `@param ${q.name.replace(/`/g, '')} ${q.docs!.join(' ')}`);
      const docs = [
        ...(pda.docs || []),
        ...(p === ctx.program ? [] : [`A PDA of the ${p.name} program.`]),
        ...(paramDocs.length ? ['', ...paramDocs] : []),
        '@return the address and its bump.',
      ];
      // Two programs may use the same name: the main program keeps the short one.
      const clash = p !== ctx.program && ownNames.has(pda.name);
      const name = clash ? pascal(p.name) + pascal(pda.name) : pascal(pda.name);
      const names = [...params.map((q) => q.name), 'programId'];
      if (new Set(names).size !== names.length) ctx.unsupported.push(`two parameters with the same name (PDA ${pda.name})`);
      const fnName = `find${name}Pda`;
      ctx.pdas.push({
        pda,
        program: p,
        fnName,
        variableSeeds: params.map((q) => ({ name: q.rawName, ktType: q.kt, type: (pda.seeds as any[]).find((s) => s.name === q.rawName).type })),
      });

      const code = seeds.join(' ') + params.map((q) => q.kt).join(' ') + programId;
      const imports = [
        'com.solana.publickey.ProgramDerivedAddress',
        'com.solana.publickey.SolanaPublicKey',
        ...(code.includes('BigInteger') ? ['java.math.BigInteger'] : []),
        ...(code.includes(ctx.programObject) ? [`${ctx.basePackage}.${ctx.programObject}`] : []),
        ...(code.includes('DataWriter') ? [`${ctx.runtimePackage}.DataWriter`] : []),
        ...(code.includes('hex(') ? [`${ctx.runtimePackage}.hex`] : []),
        `${ctx.basePackage}.types.*`,
      ];

      files.set(
        relPath('pdas', `${name}Pda.kt`),
        `${fileHeader(ctx.program.name, ctx.basePackage, 'pdas', imports)}
${kdoc(docs)}suspend fun ${fnName}(
${[...params.map((q) => `    ${q.name}: ${q.kt},`), `    programId: SolanaPublicKey = ${programId},`].join('\n')}
): ProgramDerivedAddress = ProgramDerivedAddress.find(
    listOf(
${seeds.map((s: string) => `        ${s},`).join('\n')}
    ),
    programId,
).getOrThrow()
`,
      );
    }
  }
  ctx.shadowed = new Set();
}
