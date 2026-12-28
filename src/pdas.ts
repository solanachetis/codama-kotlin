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

/**
 * Whether a seed is "the program". When the address belongs to another program, the spec says that this seed is the one of
 * the IDL and the official JavaScript renderer writes the other one: such an address is not computed.
 */
export const hasProgramSeed = (pda: any): boolean => (pda.seeds ?? []).some((seed: any) => seed.value?.kind === 'programIdValueNode');

const hasLink = (node: any): boolean =>
  typeof node === 'object' && node !== null && (node.kind === 'definedTypeLinkNode' || Object.values(node).some(hasLink));

/** The PDAs of this IDL that an instruction derives with another program than ours: ours would give a wrong address. */
function pdasOfAnotherProgram(node: any, own: string, names = new Set<string>()): Set<string> {
  if (typeof node !== 'object' || node === null) return names;
  const program = node.kind === 'pdaValueNode' ? node.programId : undefined;
  const ours = program?.kind === 'programIdValueNode' || (program?.kind === 'publicKeyValueNode' && program.publicKey === own);
  if (program && !ours && node.pda?.kind === 'pdaLinkNode' && !node.pda.program) names.add(node.pda.name);
  Object.values(node).forEach((child) => pdasOfAnotherProgram(child, own, names));
  return names;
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

  if (value.kind === 'stringValueNode') return `${literal}.encodeToByteArray()`;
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
  if (type.kind === 'stringTypeNode') {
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
  const allNames = pdaPrograms.flatMap((p) => p.pdas.map((pda) => pda.name));
  const otherProgram = pdasOfAnotherProgram(ctx.program.instructions, ctx.program.publicKey);
  ctx.shadowed = new Set([ctx.programObject]);
  for (const p of pdaPrograms) {
    const defaultProgramId = p === ctx.program ? `${ctx.programObject}.PROGRAM_ID` : `SolanaPublicKey.from("${p.publicKey}")`;
    for (const pda of p.pdas || []) {
      const where = p === ctx.program ? pda.name : `${p.name}.${pda.name}`;
      if (p !== ctx.program && hasLink(pda.seeds)) {
        ctx.unsupported.push(`PDA ${where}: its seeds use a type of the ${p.name} program, only those of ${ctx.program.name} are generated`);
        continue;
      }
      if (pda.programId && pda.programId !== p.publicKey && hasProgramSeed(pda)) {
        ctx.unsupported.push(`PDA ${where}: a seed that is the program ID, for an address that belongs to another program`);
        continue;
      }
      const params: SeedParam[] = [];
      const seeds = (pda.seeds || []).map((s: any) => seedBytes(ctx, s, params));
      const programId = pda.programId ? `SolanaPublicKey.from("${pda.programId}")` : defaultProgramId;
      const noDefault = p === ctx.program && !pda.programId && otherProgram.has(pda.name);
      const paramDocs = params
        .filter((q) => q.docs && q.docs.length)
        .map((q) => `@param ${q.name.replace(/`/g, '')} ${q.docs!.join(' ')}`);
      const docs = [
        ...(pda.docs || []),
        ...(p === ctx.program ? [] : [`A PDA of the ${p.name} program.`]),
        ...(paramDocs.length ? ['', ...paramDocs] : []),
        ...(noDefault ? ['@param programId the program that owns the address: an instruction uses another one than this program.'] : []),
        '@return the address and its bump.',
      ];
      // Several programs may use the same name: only the main program keeps the short one.
      const clash = p !== ctx.program && allNames.indexOf(pda.name) !== allNames.lastIndexOf(pda.name);
      const name = clash ? pascal(p.name) + pascal(pda.name) : pascal(pda.name);
      const names = params.map((q) => q.name);
      if (new Set(names).size !== names.length) ctx.unsupported.push(`two parameters with the same name (PDA ${where})`);
      if (names.includes('programId')) ctx.unsupported.push(`seed named programId (PDA ${where}): it is the name of the program that owns the address`);
      const fnName = `find${name}Pda`;
      ctx.pdas.push({
        pda,
        program: p,
        fnName,
        variableSeeds: params.map((q) => ({ name: q.rawName, ktType: q.kt, type: (pda.seeds as any[]).find((s) => s.name === q.rawName).type })),
      });

      const code = seeds.join(' ') + params.map((q) => q.kt).join(' ') + (noDefault ? '' : programId);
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
${[...params.map((q) => `    ${q.name}: ${q.kt},`), `    programId: SolanaPublicKey${noDefault ? '' : ` = ${programId}`},`].join('\n')}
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
