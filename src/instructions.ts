import type { RenderContext } from './context.js';
import { camel, fileHeader, ident, kdoc, pascal, screaming } from './naming.js';
import { ktType, readExpr, valueLiteral, writeStmts } from './types.js';

interface Param {
  name: string;
  rawName: string;
  kt: string;
  def: string | null;
  docs?: readonly string[];
}

interface PdaDefaultInfo {
  accountName: string;
  paramName: string;
  pdaFnName: string;
  seedArgs: Array<{ seedName: string; expr: string; deps: string[] }>;
}

interface ParserEntry {
  ix: any;
  skipped?: boolean;
  fnName?: string;
  fields?: Param[];
  accountReads?: string[];
  argReads?: string[];
  discStmts?: string[];
  minAccounts?: number;
}

function resolvePdaDefault(
  ctx: RenderContext,
  acc: any,
  accountNames: Set<string>,
  argNameMap: Map<string, string>,
  argTypes: Map<string, any>,
): PdaDefaultInfo | null {
  const def = acc.defaultValue;
  if (!def || def.kind !== 'pdaValueNode') return null;
  if (def.pda?.kind !== 'pdaLinkNode') return null;
  const pdaInfo = ctx.pdaMap.get(def.pda.name);
  if (!pdaInfo) return null;

  const seedArgs: Array<{ seedName: string; expr: string; deps: string[] }> = [];
  for (const s of def.seeds || []) {
    if (s.kind !== 'pdaSeedValueNode') return null;
    const val = s.value;
    let expr: string | null = null;
    const deps: string[] = [];
    if (val.kind === 'accountValueNode') {
      if (!accountNames.has(val.name)) return null;
      expr = ident(val.name);
      deps.push(val.name);
    } else if (val.kind === 'argumentValueNode') {
      const mapped = argNameMap.get(val.name);
      if (!mapped) return null;
      expr = mapped;
    } else if (val.kind === 'programIdValueNode') {
      expr = 'programId';
    } else {
      const argType = argTypes.get(s.name) || { kind: 'publicKeyTypeNode' };
      expr = valueLiteral(ctx, val, argType);
    }
    if (expr === null) return null;
    seedArgs.push({ seedName: ident(s.name), expr, deps });
  }

  return {
    accountName: acc.name,
    paramName: ident(acc.name),
    pdaFnName: pdaInfo.fnName,
    seedArgs,
  };
}

export function renderInstructions(
  ctx: RenderContext,
  files: Map<string, string>,
  relPath: (sub: string, file: string) => string,
): void {
  const parsers: ParserEntry[] = [];

  for (const ix of ctx.program.instructions) {
    const fnName = `${camel(ix.name)}Instruction`;
    const params: Param[] = [];
    const metas: string[] = [];
    const accountReads: string[] = [];
    const argReads: string[] = [];
    const discStmts: string[] = [];
    let discOk = true;

    const remainingSignerArgs = (ix.remainingAccounts || [])
      .filter((r: any) => r.isSigner === true && r.value.kind === 'argumentValueNode')
      .map((r: any) => ident(r.value.name));

    const omitOptional = ix.optionalAccountStrategy === 'omitted';
    const optionalCount = ix.accounts.filter((a: any) => a.isOptional).length;
    const optionalTrailing = ix.accounts.every(
      (a: any, i: number) => !a.isOptional || ix.accounts.slice(i).every((b: any) => b.isOptional),
    );
    const minAccounts = omitOptional ? ix.accounts.length - optionalCount : ix.accounts.length;

    const accountNames = new Set<string>(ix.accounts.map((a: any) => a.name));
    const argNameMap = new Map<string, string>();
    const argTypes = new Map<string, any>();
    for (const arg of ix.arguments) {
      const mapped = ident(accountNames.has(arg.name) ? `${arg.name}Arg` : arg.name);
      argNameMap.set(arg.name, mapped);
      argTypes.set(arg.name, arg.type);
    }

    const pdaDefaults: PdaDefaultInfo[] = [];

    ix.accounts.forEach((acc: any, i: number) => {
      const n = ident(acc.name);
      accountReads.push(
        !acc.isOptional
          ? `val ${n} = metas[${i}].publicKey`
          : omitOptional
            ? `val ${n} = metas.getOrNull(${i})?.publicKey`
            : `val ${n} = metas[${i}].publicKey.takeUnless { it.bytes.contentEquals(ixProgramId.bytes) }`,
      );
      let def: string | null = null;
      if (acc.defaultValue) {
        if (acc.defaultValue.kind === 'pdaValueNode') {
          const resolved = resolvePdaDefault(ctx, acc, accountNames, argNameMap, argTypes);
          if (resolved) {
            pdaDefaults.push(resolved);
          } else {
            ctx.unsupported.push(`account default pdaValueNode (${ix.name}.${acc.name}) -> unresolved`);
          }
        } else {
          def = valueLiteral(ctx, acc.defaultValue, { kind: 'publicKeyTypeNode' });
          if (def === null && acc.defaultValue.kind !== 'identityValueNode') {
            ctx.unsupported.push(`account default ${acc.defaultValue.kind} (${ix.name}.${acc.name}) -> made required`);
          }
        }
      }
      if (acc.isOptional && def === null) def = 'null';
      params.push({ name: n, rawName: acc.name, kt: acc.isOptional ? 'SolanaPublicKey?' : 'SolanaPublicKey', def, docs: acc.docs });

      let signer: string;
      if (acc.isSigner === 'either') {
        if (remainingSignerArgs.length) {
          signer = remainingSignerArgs.map((r: string) => `${r}.isEmpty()`).join(' && ');
        } else {
          params.push({
            name: `${n}IsSigner`,
            rawName: `${acc.name}IsSigner`,
            kt: 'Boolean',
            def: 'true',
            docs: [`Whether \`${acc.name}\` signs this instruction.`],
          });
          accountReads.push(`val ${n}IsSigner = metas[${i}].isSigner`);
          signer = `${n}IsSigner`;
        }
      } else {
        signer = acc.isSigner ? 'true' : 'false';
      }

      if (acc.isOptional && omitOptional) {
        metas.push(`if (${n} != null) add(AccountMeta(${n}, isSigner = ${signer}, isWritable = ${acc.isWritable}))`);
      } else if (acc.isOptional) {
        metas.push(
          `add(if (${n} != null) AccountMeta(${n}, isSigner = ${signer}, isWritable = ${acc.isWritable}) else AccountMeta(programId, isSigner = false, isWritable = false))`,
        );
      } else {
        metas.push(`add(AccountMeta(${n}, isSigner = ${signer}, isWritable = ${acc.isWritable}))`);
      }
    });

    const dataStmts: string[] = [];
    for (const arg of ix.arguments) {
      const n = argNameMap.get(arg.name)!;
      const hint = pascal(ix.name) + pascal(arg.name);
      if (arg.defaultValueStrategy === 'omitted' && arg.defaultValue) {
        const stmts = writeStmts(ctx, arg.type, valueLiteral(ctx, arg.defaultValue, arg.type)!, hint);
        dataStmts.push(...stmts);
        if (argReads.length) discOk = false;
        else discStmts.push(...stmts);
        continue;
      }
      const def = arg.defaultValue ? valueLiteral(ctx, arg.defaultValue, arg.type) : null;
      if (arg.defaultValue && def === null) {
        ctx.unsupported.push(`argument default ${arg.defaultValue.kind} (${ix.name}.${arg.name}) -> made required`);
      }
      params.push({ name: n, rawName: arg.name, kt: ktType(ctx, arg.type, hint), def, docs: arg.docs });
      dataStmts.push(...writeStmts(ctx, arg.type, n, hint));
      argReads.push(`val ${n} = ${readExpr(ctx, arg.type, hint)}`);
    }

    const remaining = (ix.remainingAccounts || []).filter((r: any) => r.value.kind === 'argumentValueNode');
    for (const r of ix.remainingAccounts || []) {
      if (r.value.kind !== 'argumentValueNode') {
        ctx.unsupported.push(`remaining accounts ${r.value.kind} (${ix.name})`);
        continue;
      }
      const n = ident(r.value.name);
      params.push({
        name: n,
        rawName: r.value.name,
        kt: 'List<SolanaPublicKey>',
        def: r.isOptional ? 'emptyList()' : null,
        docs: r.docs,
      });
      metas.push(`${n}.forEach { add(AccountMeta(it, isSigner = ${r.isSigner === true}, isWritable = ${r.isWritable === true})) }`);
      accountReads.push(`val ${n} = metas.drop(${ix.accounts.length}).map { it.publicKey }`);
    }

    const omittedOk = !omitOptional || optionalCount === 0 || (optionalCount === 1 && optionalTrailing && remaining.length === 0);
    if (discOk && discStmts.length && remaining.length <= 1 && omittedOk) {
      parsers.push({ ix, fnName, fields: params.slice(), accountReads, argReads, discStmts, minAccounts });
    } else {
      parsers.push({ ix, skipped: true });
    }
    params.push({ name: 'programId', rawName: 'programId', kt: 'SolanaPublicKey', def: `${ctx.programObject}.PROGRAM_ID`, docs: [] });

    const ordered = [...params.filter((p) => p.def === null), ...params.filter((p) => p.def !== null)];
    const paramDocs = params
      .filter((p) => p.docs && p.docs.length)
      .map((p) => `@param ${p.name.replace(/`/g, '')} ${p.docs!.join(' ')}`);
    const docs = [...(ix.docs || []), ...(paramDocs.length ? ['', ...paramDocs] : [])];

    let body = `${kdoc(docs)}fun ${fnName}(
${ordered.map((p) => `    ${p.name}: ${p.kt}${p.def !== null ? ' = ' + p.def : ''},`).join('\n')}
): TransactionInstruction {
    val w = DataWriter()
${dataStmts.map((l) => `    ${l}`).join('\n')}
    return TransactionInstruction(
        programId,
${metas.length ? `        buildList {\n${metas.map((m) => `            ${m}`).join('\n')}\n        },` : '        emptyList(),'}
        w.toByteArray(),
    )
}
`;

    const pdaImports: string[] = [];
    if (pdaDefaults.length) {
      const pdaAccountSet = new Set(pdaDefaults.map((d) => d.accountName));
      const asyncParams = params.map((p) =>
        pdaAccountSet.has(p.rawName)
          ? { ...p, kt: 'SolanaPublicKey?', def: 'null' }
          : p,
      );
      const orderedAsync = [
        ...asyncParams.filter((p) => p.def === null),
        ...asyncParams.filter((p) => p.def !== null),
      ];

      // Order PDA resolutions so dependent PDAs are derived after their dependencies.
      const resolvedOrder: PdaDefaultInfo[] = [];
      const pending = [...pdaDefaults];
      const resolvedNames = new Set<string>();
      while (pending.length) {
        const idx = pending.findIndex((d) =>
          d.seedArgs.every((s) => s.deps.every((dep) => !pdaAccountSet.has(dep) || resolvedNames.has(dep))),
        );
        const next = pending.splice(idx === -1 ? 0 : idx, 1)[0];
        resolvedOrder.push(next);
        resolvedNames.add(next.accountName);
      }

      const resolvedVar = (raw: string) => `resolved${pascal(raw)}`;
      const resolveLines = resolvedOrder.map((d) => {
        pdaImports.push(`${ctx.basePackage}.pdas.${d.pdaFnName}`);
        const callArgs = d.seedArgs
          .map((s) => {
            const expr = s.deps.length === 1 && pdaAccountSet.has(s.deps[0]) ? resolvedVar(s.deps[0]) : s.expr;
            return `${s.seedName} = ${expr}`;
          })
          .join(', ');
        return `    val ${resolvedVar(d.accountName)} = ${d.paramName} ?: ${d.pdaFnName}(${callArgs}).publicKey`;
      });

      const forwardArgs = ordered
        .map((p) => `${p.name} = ${pdaAccountSet.has(p.rawName) ? resolvedVar(p.rawName) : p.name}`)
        .join(',\n        ');

      body += `\n${kdoc([
        ...(ix.docs || []),
        'Async variant that automatically derives PDA-defaulted accounts when omitted.',
      ])}suspend fun ${fnName}Async(
${orderedAsync.map((p) => `    ${p.name}: ${p.kt}${p.def !== null ? ' = ' + p.def : ''},`).join('\n')}
): TransactionInstruction {
${resolveLines.join('\n')}
    return ${fnName}(
        ${forwardArgs},
    )
}
`;
    }

    const imports = [
      'com.solana.publickey.SolanaPublicKey',
      'com.solana.transaction.AccountMeta',
      'com.solana.transaction.TransactionInstruction',
      ...(body.includes('BigInteger') ? ['java.math.BigInteger'] : []),
      `${ctx.basePackage}.${ctx.programObject}`,
      ...ctx.runtimeImports,
      `${ctx.basePackage}.types.*`,
      ...pdaImports,
    ];

    files.set(
      relPath('instructions', `${pascal(ix.name)}.kt`),
      `${fileHeader(ctx.program.name, ctx.basePackage, 'instructions', imports)}\n${body}`,
    );
  }

  // Parsing: bytes + accounts -> which instruction, with its accounts by name and its arguments.
  const parsable = parsers.filter((p) => !p.skipped);
  if (parsable.length) {
    const sealed = `${ctx.programName}Instruction`;
    const discConst = (p: ParserEntry) => `${screaming(p.ix.name)}_DISCRIMINATOR`;
    const discKotlin = (p: ParserEntry) => `DataWriter().also { w -> ${p.discStmts!.join('; ')} }.toByteArray()`;
    const seen = new Map<string, string>();
    for (const p of parsable) {
      const key = p.discStmts!.join(';');
      if (seen.has(key)) ctx.unsupported.push(`parse: ${p.ix.name} and ${seen.get(key)} share a discriminator`);
      seen.set(key, p.ix.name);
    }

    const variants = parsable.map((p) => {
      const name = pascal(p.ix.name);
      const fields = p.fields!.filter((f) => f.name !== 'programId');
      const call = `${p.fnName}(${[...fields.map((f) => `${f.name} = ${f.name}`), 'programId = programId'].join(', ')})`;
      const override = `override fun toInstruction(programId: SolanaPublicKey): TransactionInstruction = ${call}`;
      return fields.length
        ? `${kdoc(p.ix.docs, '    ')}    data class ${name}(\n${fields.map((f) => `        val ${f.name}: ${f.kt},`).join('\n')}\n    ) : ${sealed}() {\n        ${override}\n    }`
        : `${kdoc(p.ix.docs, '    ')}    data object ${name} : ${sealed}() {\n        ${override}\n    }`;
    });

    const parseFns = parsable.map((p) => {
      const name = pascal(p.ix.name);
      const fields = p.fields!.filter((f) => f.name !== 'programId');
      return `private val ${discConst(p)} = ${discKotlin(p)}

private fun parse${name}(ixData: ByteArray, metas: List<AccountMeta>, ixProgramId: SolanaPublicKey): ${sealed}.${name}? {
    if (!ixData.startsWithBytes(${discConst(p)}) || metas.size < ${p.minAccounts}) return null
    return runCatching {
        val r = DataReader(ixData, ${discConst(p)}.size)
${[...p.argReads!, ...p.accountReads!].map((l) => `        ${l}`).join('\n')}
        if (r.hasRemaining()) return null
        ${fields.length ? `${sealed}.${name}(${fields.map((f) => `${f.name} = ${f.name}`).join(', ')})` : `${sealed}.${name}`}
    }.getOrNull()
}`;
    });

    const skipped = parsers.filter((p) => p.skipped).map((p) => p.ix.name);
    const parserBody = `/** A decoded ${ctx.program.name} instruction: which one it is, its accounts by name and its arguments. */
sealed class ${sealed} {
    /** Builds this instruction again with the generated builder: same data bytes, same accounts. */
    abstract fun toInstruction(programId: SolanaPublicKey = ${ctx.programObject}.PROGRAM_ID): TransactionInstruction

${variants.join('\n\n')}
}

/**
 * Decodes [instruction] if it belongs to the program (by default [${ctx.programObject}.PROGRAM_ID]) and its data
 * starts with the discriminator of one of its instructions, else returns null. Every data byte must be read and
 * there must be enough accounts, so a lucky prefix is not enough.${skipped.length ? `\n *\n * Not recognized (no leading discriminator, several remaining-account lists, or left-out optional accounts that would be ambiguous): ${skipped.join(', ')}.` : ''}
 */
fun parse${ctx.programName}Instruction(
    instruction: TransactionInstruction,
    programId: SolanaPublicKey = ${ctx.programObject}.PROGRAM_ID,
): ${sealed}? {
    if (!instruction.programId.bytes.contentEquals(programId.bytes)) return null
    for (parse in PARSERS) parse(instruction.data, instruction.accounts, programId)?.let { return it }
    return null
}

private val PARSERS: List<(ByteArray, List<AccountMeta>, SolanaPublicKey) -> ${sealed}?> = listOf(
${parsable.map((p) => `    ::parse${pascal(p.ix.name)},`).join('\n')}
)

private fun ByteArray.startsWithBytes(prefix: ByteArray) = size >= prefix.size && copyOfRange(0, prefix.size).contentEquals(prefix)

${parseFns.join('\n\n')}
`;

    const imports = [
      'com.solana.publickey.SolanaPublicKey',
      'com.solana.transaction.AccountMeta',
      'com.solana.transaction.TransactionInstruction',
      ...(parserBody.includes('BigInteger') ? ['java.math.BigInteger'] : []),
      `${ctx.basePackage}.${ctx.programObject}`,
      ...ctx.runtimeImports,
      `${ctx.basePackage}.types.*`,
    ];

    files.set(
      relPath('instructions', `${sealed}.kt`),
      `${fileHeader(ctx.program.name, ctx.basePackage, 'instructions', imports)}\n${parserBody}`,
    );
  }
}
