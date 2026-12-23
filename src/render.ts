import { join } from 'node:path';
import { rootNodeVisitor, type RootNode, type Visitor } from 'codama';
import { RenderContext, type RenderKotlinOptions } from './context.js';
import { renderDataIo } from './dataIo.js';
import { renderInstructions } from './instructions.js';
import { fileHeader, kdoc, ktString, pascal, screaming } from './naming.js';
import { fromV2, idlKind } from './fromV2.js';
import { normalizeRoot } from './normalize.js';
import { writeGenerated } from './output.js';
import { checkNames, checkPackage } from './validate.js';
import { renderPdas } from './pdas.js';
import { hasData, ktType, sealedEnum, structClass } from './types.js';

export interface RenderResult {
  readonly files: Map<string, string>;
  readonly programName: string;
  readonly stats: {
    readonly files: number;
    readonly instructions: number;
    readonly accounts: number;
    readonly definedTypes: number;
    readonly errors: number;
    readonly pdas: number;
  };
}

/** Reports two files with the same path. Windows and macOS do not tell upper case from lower case. */
class FileMap extends Map<string, string> {
  private readonly paths = new Set<string>();

  constructor(private readonly unsupported: string[]) {
    super();
  }

  override set(path: string, content: string): this {
    const key = path.toLowerCase();
    if (this.paths.has(key)) this.unsupported.push(`two generated files named ${path}`);
    this.paths.add(key);
    return super.set(path, content);
  }
}

function checkVersion(version: string): void {
  const major = Number.parseInt(version, 10);
  if (major === 2) return;
  const advice = major === 1 ? '. Convert this one first: npx codama upgrade <idl.json>' : '';
  throw new Error(`codama-kotlin reads Codama 2 IDLs, not Codama ${version}${advice}`);
}

/**
 * Pure renderer: turns a Codama `RootNode` into a map of relative Kotlin file paths -> contents.
 * Throws if the IDL is not a Codama 2 one, or contains any node that is not yet supported (fail-fast).
 */
export function renderKotlinFiles(root: RootNode, options: RenderKotlinOptions): RenderResult {
  if (!root || root.kind !== 'rootNode') {
    throw new Error('Expected a Codama rootNode');
  }

  checkVersion(root.version);

  checkPackage(options.packageName);
  if (options.runtimePackage) checkPackage(options.runtimePackage);
  const ctx = new RenderContext(normalizeRoot(fromV2(root)), options);
  checkNames(ctx);
  const files = new FileMap(ctx.unsupported);
  const relPath = (sub: string, file: string, pkg = ctx.basePackage): string =>
    join(...pkg.split('.'), ...(sub ? [sub] : []), file);

  // Program object
  files.set(
    relPath('', `${ctx.programObject}.kt`),
    `${fileHeader(ctx.program.name, ctx.basePackage, '', ['com.solana.publickey.SolanaPublicKey'])}
${kdoc(ctx.program.docs)}object ${ctx.programObject} {
    val PROGRAM_ID: SolanaPublicKey = SolanaPublicKey.from("${ctx.program.publicKey}")
}
`,
  );

  // Binary helpers (DataIo.kt)
  if (ctx.emitRuntime) {
    const isShared = Boolean(options.runtimePackage && options.runtimePackage !== options.packageName);
    files.set(
      relPath('', 'DataIo.kt', ctx.runtimePackage),
      renderDataIo(ctx.program.name, ctx.runtimePackage, isShared),
    );
  }

  // Defined types
  for (const t of ctx.program.definedTypes) {
    const name = pascal(t.name);
    ctx.checkClassName('type', t.name);
    let body: string;
    if (t.type.kind === 'enumTypeNode' && hasData(t.type)) {
      body = sealedEnum(ctx, name, t.type, t.docs);
    } else if (t.type.kind === 'enumTypeNode') {
      // Read and written by position, so a custom number would give wrong bytes.
      if ((t.type.variants ?? []).some((v: any, i: number) => (v.discriminator ?? i) !== i)) {
        ctx.unsupported.push(`custom discriminator in an enum without data (${t.name})`);
      }
      ctx.checkConstants(name, t.type.variants.map((v: any) => screaming(v.name)));
      body = `${kdoc(t.docs)}enum class ${name} {\n${(t.type.variants || []).map((v: any) => `${kdoc(v.docs, '    ')}    ${screaming(v.name)},`).join('\n')}\n}\n`;
    } else if (t.type.kind === 'structTypeNode') {
      body = structClass(ctx, name, t.type, t.docs);
    } else {
      // An alias: written in place where it is used. Kotlin only needs a class for the struct it may contain.
      ktType(ctx, t.type, t.name);
      continue;
    }
    const imports = [
      'com.solana.publickey.SolanaPublicKey',
      ...(body.includes('BigInteger') ? ['java.math.BigInteger'] : []),
      ...ctx.runtimeImports,
    ];
    files.set(relPath('types', `${name}.kt`), `${fileHeader(ctx.program.name, ctx.basePackage, 'types', imports)}\n${body}`);
  }

  // Accounts. Their classes hide the types with the same name.
  ctx.shadowed = new Set(ctx.program.accounts.map((a) => pascal(a.name)));
  for (const a of ctx.program.accounts) {
    ctx.checkClassName('account', a.name);
    const name = pascal(a.name);
    if (a.data?.kind !== 'structTypeNode') {
      ctx.unsupported.push(`account data ${idlKind(a.data)} (${a.name})`);
      continue;
    }
    const extra = a.size != null ? `        const val SIZE: Int = ${a.size}\n\n` : '';
    const body = structClass(ctx, name, a.data, a.docs, extra);
    const imports = [
      'com.solana.publickey.SolanaPublicKey',
      ...(body.includes('BigInteger') ? ['java.math.BigInteger'] : []),
      ...ctx.runtimeImports,
      `${ctx.basePackage}.types.*`,
    ];
    files.set(relPath('accounts', `${name}.kt`), `${fileHeader(ctx.program.name, ctx.basePackage, 'accounts', imports)}\n${body}`);
  }

  ctx.shadowed = new Set();

  // Errors
  if (ctx.program.errors.length) {
    const name = `${ctx.programName}Error`;
    ctx.checkConstants(name, ctx.program.errors.map((e: any) => screaming(e.name)));
    // A program may use any u32: beyond an Int, all the codes become Longs.
    const long = ctx.program.errors.some((e: any) => e.code > 0x7fffffff);
    const type = long ? 'Long' : 'Int';
    const entries = ctx.program.errors
      .map((e: any) => `${kdoc(e.docs, '    ')}    ${screaming(e.name)}(${e.code}${long ? 'L' : ''}, ${ktString(e.message ?? '')}),`)
      .join('\n');
    files.set(
      relPath('errors', `${name}.kt`),
      `${fileHeader(ctx.program.name, ctx.basePackage, 'errors', [])}
enum class ${name}(val code: ${type}, val description: String) {
${entries}
    ;

    companion object {
        fun fromCode(code: ${type}): ${name}? = entries.firstOrNull { it.code == code }
    }
}
`,
    );
  }

  // PDAs must be rendered before instructions so pdaValueNode defaults can resolve them.
  renderPdas(ctx, files, relPath);

  // Instructions + parsers
  renderInstructions(ctx, files, relPath);

  // Inline structs discovered while rendering instructions (e.g. batch items). Rendering one may add another.
  for (const { name, struct } of ctx.inlineStructs) {
    ctx.checkClassName('type', name);
    const body = structClass(ctx, name, struct, []);
    const imports = [
      'com.solana.publickey.SolanaPublicKey',
      ...(body.includes('BigInteger') ? ['java.math.BigInteger'] : []),
      ...ctx.runtimeImports,
    ];
    files.set(relPath('types', `${name}.kt`), `${fileHeader(ctx.program.name, ctx.basePackage, 'types', imports)}\n${body}`);
  }

  if (ctx.unsupported.length) {
    throw new Error('Unsupported Codama nodes:\n  ' + [...new Set(ctx.unsupported)].join('\n  '));
  }

  // Only import the types package when it exists.
  const typesDir = relPath('types', '');
  const hasTypes = [...files.keys()].some((path) => path.startsWith(typesDir));
  const typesImport = `import ${ctx.basePackage}.types.*\n`;
  const finished = new Map([...files].map(([path, content]) => [path, hasTypes ? content : content.replace(typesImport, '')]));

  return {
    files: finished,
    programName: ctx.program.name,
    stats: {
      files: files.size,
      instructions: ctx.program.instructions.length,
      accounts: ctx.program.accounts.length,
      definedTypes: ctx.program.definedTypes.length,
      errors: ctx.program.errors.length,
      pdas: ctx.pdas.length,
    },
  };
}

/**
 * Codama visitor that returns the generated Kotlin files as a `Map<string, string>`
 * without writing to disk (useful for tests or custom pipelines).
 */
export function getRenderMapVisitor(options: RenderKotlinOptions): Visitor<Map<string, string>, 'rootNode'> {
  return rootNodeVisitor((root) => renderKotlinFiles(root, options).files);
}

/** Generates the client of a program and writes it to `outDir`. */
export function writeKotlinFiles(root: RootNode, outDir: string, options: RenderKotlinOptions): RenderResult {
  const result = renderKotlinFiles(root, options);
  writeGenerated(outDir, options.packageName, result.programName, result.files, options.deleteFolderBeforeRendering ?? true);
  return result;
}

/**
 * Official-style Codama visitor that generates a typed Kotlin client for `web3-solana`
 * and writes it to `outDir`.
 *
 * Usage:
 * ```ts
 * import { createFromRoot } from 'codama';
 * import { renderVisitor } from 'codama-kotlin';
 *
 * codama.accept(renderVisitor('src/main/kotlin', { packageName: 'com.example.myprogram' }));
 * ```
 */
export function renderVisitor(outDir: string, options: RenderKotlinOptions): Visitor<RenderResult, 'rootNode'> {
  return rootNodeVisitor((root) => writeKotlinFiles(root, outDir, options));
}
