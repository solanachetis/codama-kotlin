import type { RenderContext } from './context.js';
import { fileHeader, ident, kdoc, pascal } from './naming.js';
import { ktType, num, writeStmts } from './types.js';

interface SeedParam {
  name: string;
  rawName: string;
  kt: string;
  docs?: readonly string[];
}

function seedBytes(ctx: RenderContext, seed: any, params: SeedParam[]): string {
  if (seed.kind === 'constantPdaSeedNode') {
    const { type, value } = seed;
    if (value.kind === 'programIdValueNode') return 'programId.bytes';
    if (value.kind === 'stringValueNode' && type.kind === 'stringTypeNode' && (type.encoding || 'utf8') === 'utf8') {
      return `${JSON.stringify(value.string)}.encodeToByteArray()`;
    }
    if (value.kind === 'bytesValueNode' && value.encoding === 'utf8') {
      return `${JSON.stringify(value.data)}.encodeToByteArray()`;
    }
    if (value.kind === 'bytesValueNode' && value.encoding === 'base16') {
      return `hex("${value.data}")`;
    }
    if (value.kind === 'publicKeyValueNode') {
      return `SolanaPublicKey.from("${value.publicKey}").bytes`;
    }
    if (value.kind === 'numberValueNode' && type.kind === 'numberTypeNode') {
      return `DataWriter().also { w -> ${writeStmts(ctx, type, num(ctx, type).lit(value.number), '').join('; ')} }.toByteArray()`;
    }
    ctx.unsupported.push(`constant PDA seed ${type.kind} = ${value.kind}`);
    return 'TODO()';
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
      const name = pascal(pda.name);
      const fnName = `find${name}Pda`;
      ctx.pdaMap.set(pda.name, {
        pda,
        program: p,
        fnName,
        variableSeeds: params.map((q) => ({ name: q.rawName, ktType: q.kt })),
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
}
