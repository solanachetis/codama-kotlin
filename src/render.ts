import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootNodeVisitor, type RootNode, type Visitor } from 'codama';
import { RenderContext, type RenderKotlinOptions } from './context.js';
import { renderDataIo } from './dataIo.js';
import { renderInstructions } from './instructions.js';
import { fileHeader, kdoc, pascal, screaming } from './naming.js';
import { renderPdas } from './pdas.js';
import { hasData, sealedEnum, structClass } from './types.js';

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

/**
 * Pure renderer: turns a Codama `RootNode` into a map of relative Kotlin file paths -> contents.
 * Throws if the IDL contains any Codama node that is not yet supported (fail-fast).
 */
export function renderKotlinFiles(root: RootNode, options: RenderKotlinOptions): RenderResult {
  if (!root || root.kind !== 'rootNode') {
    throw new Error('Expected a Codama rootNode');
  }

  const ctx = new RenderContext(root, options);
  const files = new Map<string, string>();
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
    let body: string;
    if (t.type.kind === 'enumTypeNode' && hasData(t.type)) {
      body = sealedEnum(ctx, name, t.type, t.docs);
    } else if (t.type.kind === 'enumTypeNode') {
      body = `${kdoc(t.docs)}enum class ${name} {\n${(t.type.variants || []).map((v: any) => `${kdoc(v.docs, '    ')}    ${screaming(v.name)},`).join('\n')}\n}\n`;
    } else if (t.type.kind === 'structTypeNode') {
      body = structClass(ctx, name, t.type, t.docs);
    } else {
      ctx.unsupported.push(`defined type ${t.type.kind}`);
      continue;
    }
    const imports = [
      'com.solana.publickey.SolanaPublicKey',
      ...(body.includes('BigInteger') ? ['java.math.BigInteger'] : []),
      ...ctx.runtimeImports,
    ];
    files.set(relPath('types', `${name}.kt`), `${fileHeader(ctx.program.name, ctx.basePackage, 'types', imports)}\n${body}`);
  }

  // Accounts
  for (const a of ctx.program.accounts) {
    const name = pascal(a.name);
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

  // Errors
  if (ctx.program.errors.length) {
    const name = `${ctx.programName}Error`;
    const entries = ctx.program.errors
      .map((e: any) => `${kdoc(e.docs, '    ')}    ${screaming(e.name)}(${e.code}, ${JSON.stringify(e.message)}),`)
      .join('\n');
    files.set(
      relPath('errors', `${name}.kt`),
      `${fileHeader(ctx.program.name, ctx.basePackage, 'errors', [])}
enum class ${name}(val code: Int, val description: String) {
${entries}
    ;

    companion object {
        fun fromCode(code: Int): ${name}? = entries.firstOrNull { it.code == code }
    }
}
`,
    );
  }

  // PDAs must be rendered before instructions so pdaValueNode defaults can resolve them.
  renderPdas(ctx, files, relPath);

  // Instructions + parsers
  renderInstructions(ctx, files, relPath);

  // Inline structs discovered while rendering instructions (e.g. batch items)
  for (const { name, struct } of ctx.inlineStructs) {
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
  const hasTypes = ctx.program.definedTypes.length > 0 || ctx.inlineStructs.length > 0;
  if (!hasTypes) {
    const typesImport = `import ${ctx.basePackage}.types.*\n`;
    for (const [path, content] of files) {
      files.set(path, content.replace(typesImport, ''));
    }
  }

  return {
    files,
    programName: ctx.program.name,
    stats: {
      files: files.size,
      instructions: ctx.program.instructions.length,
      accounts: ctx.program.accounts.length,
      definedTypes: ctx.program.definedTypes.length,
      errors: ctx.program.errors.length,
      pdas: ctx.pdaMap.size,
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
  return rootNodeVisitor((root) => {
    const result = renderKotlinFiles(root, options);
    const pkgDir = join(outDir, ...options.packageName.split('.'));
    if (options.deleteFolderBeforeRendering ?? true) {
      rmSync(pkgDir, { recursive: true, force: true });
    }
    for (const [rel, content] of result.files) {
      const fullPath = join(outDir, rel);
      mkdirSync(join(fullPath, '..'), { recursive: true });
      writeFileSync(fullPath, content, 'utf8');
    }
    return result;
  });
}
