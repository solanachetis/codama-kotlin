import type { RenderContext } from './context.js';
import { idlKind } from './fromV2.js';
import { camel, fileHeader, ident, kdoc, pascal, screaming } from './naming.js';
import { hasProgramSeed } from './pdas.js';
import { constantHex, ktType, readExpr, valueLiteral, writeStmts } from './types.js';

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
  /** The bytes the data always starts with, in hex. */
  discHex?: string;
  minAccounts?: number;
}

/**
 * How to compute an account whose default is a PDA, or null when Kotlin cannot: the account is then required.
 */
function resolvePdaDefault(ctx: RenderContext, ix: any, acc: any, argNameMap: ReadonlyMap<string, string>): PdaDefaultInfo | null {
  const def = acc.defaultValue;
  if (def.pda?.kind !== 'pdaLinkNode') return null;
  const info = ctx.findPda(def.pda);
  // Which program is meant by a seed that is "the program" is not settled when another one owns the address (see pdas.ts).
  if (!info || (def.programId && hasProgramSeed(info.pda))) return null;

  const resolve = (value: any, seedName: string, type: any, kt: string): PdaDefaultInfo['seedArgs'][number] | null => {
    if (value.kind === 'accountValueNode') {
      const other = ix.accounts.find((a: any) => a.name === value.name);
      if (!other || other.isOptional || kt !== 'SolanaPublicKey') return null;
      return { seedName, expr: ident(value.name), deps: [value.name] };
    }
    if (value.kind === 'argumentValueNode') {
      const arg = ix.arguments.find((a: any) => a.name === value.name);
      if (!arg || arg.defaultValueStrategy === 'omitted') return null;
      if (ktType(ctx, arg.type, pascal(ix.name) + pascal(arg.name)) !== kt) return null;
      return { seedName, expr: argNameMap.get(value.name)!, deps: [] };
    }
    if (value.kind === 'programIdValueNode') return kt === 'SolanaPublicKey' ? { seedName, expr: 'programId', deps: [] } : null;
    const expr = valueLiteral(ctx, value, type);
    return expr === null ? null : { seedName, expr, deps: [] };
  };

  const given = new Map<string, any>(def.seeds.filter((s: any) => s.kind === 'pdaSeedValueNode').map((s: any) => [s.name, s.value]));
  const seedArgs = info.variableSeeds.map((seed) =>
    given.has(seed.name) ? resolve(given.get(seed.name), ident(seed.name), seed.type, seed.ktType) : null,
  );
  if (def.programId) {
    seedArgs.push(resolve(def.programId, 'programId', { kind: 'publicKeyTypeNode' }, 'SolanaPublicKey'));
  } else if (info.program === ctx.program && !info.pda.programId) {
    // The PDA belongs to the program that is called, which is not always the official one.
    seedArgs.push({ seedName: 'programId', expr: 'programId', deps: [] });
  }
  if (seedArgs.some((s) => s === null)) return null;
  return { accountName: acc.name, paramName: ident(acc.name), pdaFnName: info.fnName, seedArgs: seedArgs as PdaDefaultInfo['seedArgs'] };
}

export function renderInstructions(
  ctx: RenderContext,
  files: Map<string, string>,
  relPath: (sub: string, file: string) => string,
): void {
  const parsers: ParserEntry[] = [];
  // The parser declares one class per instruction, next to the types of their arguments.
  ctx.shadowed = new Set([
    ...ctx.program.instructions.map((ix: any) => pascal(ix.name)),
    `${ctx.programName}Instruction`,
    ctx.programObject,
  ]);

  for (const ix of ctx.program.instructions) {
    const fnName = `${camel(ix.name)}Instruction`;
    ctx.checkClassName('instruction', ix.name, ['List']);
    const params: Param[] = [];
    const metas: string[] = [];
    const accountReads: string[] = [];
    const argReads: string[] = [];
    const discStmts: string[] = [];
    let discHex = '';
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
    for (const arg of ix.arguments) {
      // Every builder has a `programId` parameter of its own: the program to call.
      const mapped = ident(accountNames.has(arg.name) || arg.name === 'programId' ? `${arg.name}Arg` : arg.name);
      argNameMap.set(arg.name, mapped);
    }

    const pdaDefaults: PdaDefaultInfo[] = [];
    const signerFlags: Param[] = [];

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
          const resolved = resolvePdaDefault(ctx, ix, acc, argNameMap);
          if (resolved) pdaDefaults.push(resolved);
        } else {
          // Defaults that only the app knows (payer, identity, a resolver...) leave the account required.
          def = valueLiteral(ctx, acc.defaultValue, { kind: 'publicKeyTypeNode' });
          if (acc.defaultValue.kind === 'accountValueNode') {
            // Kotlin only lets a default use parameters declared before it: the required ones come first.
            const other = params.find((p) => p.rawName === acc.defaultValue.name);
            if (other && other.def === null && other.kt === 'SolanaPublicKey') def = other.name;
          }
        }
      }
      // With a default that Kotlin cannot compute, leaving the account out in silence would not be what the IDL says.
      if (acc.isOptional && !acc.defaultValue) def = 'null';
      params.push({ name: n, rawName: acc.name, kt: acc.isOptional ? 'SolanaPublicKey?' : 'SolanaPublicKey', def, docs: acc.docs });

      let signer: string;
      if (acc.isSigner === 'either') {
        // Only the caller knows. With extra signers it is usually a multisig, which cannot sign itself.
        signer = `${acc.name}IsSigner`;
        signerFlags.push({
          name: signer,
          rawName: signer,
          kt: 'Boolean',
          def: remainingSignerArgs.length ? remainingSignerArgs.map((r: string) => `${r}.isEmpty()`).join(' && ') : 'true',
          docs: [`Whether \`${acc.name}\` signs this instruction.`],
        });
        accountReads.push(`val ${signer} = ${acc.isOptional && omitOptional ? `metas.getOrNull(${i})?.isSigner ?: true` : `metas[${i}].isSigner`}`);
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
        const constant = valueLiteral(ctx, arg.defaultValue, arg.type);
        if (constant === null) ctx.unsupported.push(`constant ${idlKind(arg.defaultValue)} (${ix.name}.${arg.name})`);
        const stmts = writeStmts(ctx, arg.type, constant ?? 'null', hint);
        dataStmts.push(...stmts);
        const bytes = constantHex(ctx, arg.type, arg.defaultValue);
        if (constant !== null && bytes === null) {
          ctx.unsupported.push(`constant ${idlKind(arg.defaultValue)} for a ${idlKind(arg.type)} (${ix.name}.${arg.name})`);
        }
        if (argReads.length) discOk = false;
        else {
          discStmts.push(...stmts);
          discHex += bytes ?? '';
        }
        continue;
      }
      const def = arg.defaultValue ? valueLiteral(ctx, arg.defaultValue, arg.type) : null;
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
      // One list has one kind of account, so "some of them sign" cannot be written.
      if (r.isSigner === 'either') ctx.unsupported.push(`remaining accounts that may or may not sign (${ix.name})`);
      const n = ident(r.value.name);
      params.push({
        name: n,
        rawName: r.value.name,
        kt: `${ctx.std('List')}<SolanaPublicKey>`,
        def: r.isOptional ? 'emptyList()' : null,
        docs: r.docs,
      });
      metas.push(`${n}.forEach { add(AccountMeta(it, isSigner = ${r.isSigner === true}, isWritable = ${r.isWritable === true})) }`);
      accountReads.push(`val ${n} = metas.drop(${ix.accounts.length}).map { it.publicKey }`);
    }

    // Last, because their default may use the lists of extra signers.
    params.push(...signerFlags);

    const omittedOk = !omitOptional || optionalCount === 0 || (optionalCount === 1 && optionalTrailing && remaining.length === 0);
    if (discOk && discHex && remaining.length <= 1 && omittedOk) {
      parsers.push({ ix, fnName, fields: params.slice(), accountReads, argReads, discStmts, discHex, minAccounts });
    } else {
      parsers.push({ ix, discHex, skipped: true });
    }
    params.push({ name: 'programId', rawName: 'programId', kt: 'SolanaPublicKey', def: `${ctx.programObject}.PROGRAM_ID`, docs: [] });

    const names = params.map((p) => p.name);
    for (const clash of new Set(names.filter((n, i) => names.indexOf(n) !== i))) {
      ctx.unsupported.push(clash === 'programId' ? `account named programId (${ix.name}): the builder gives this name to the program to call` : `two parameters named ${clash} (${ix.name})`);
    }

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
          : // Its default is an account that may be left out here, so the caller has to give it.
            pdaDefaults.some((d) => d.paramName === p.def)
            ? { ...p, def: null }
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

      const resolvedVar = (raw: string) => {
        const name = `resolved${pascal(raw)}`;
        return params.some((p) => p.name === name) ? `${name}_` : name;
      };
      const resolveLines = resolvedOrder.map((d) => {
        pdaImports.push(`${ctx.basePackage}.pdas.${d.pdaFnName}`);
        const callArgs = d.seedArgs
          .map((s) => {
            const expr = s.deps.length === 1 && pdaAccountSet.has(s.deps[0]) ? resolvedVar(s.deps[0]) : s.expr;
            return `${s.seedName} = ${expr}`;
          })
          .join(', ');
        return `    val ${resolvedVar(d.accountName)} = ${d.paramName} ?: ${d.pdaFnName}(${callArgs})`;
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
  // When a discriminator starts like another one, the same bytes may be either instruction.
  const constants = parsers.map((p) => p.discHex!);
  parsers.forEach((p, i) => {
    p.skipped ||= constants.some((other, j) => j !== i && other !== '' && (other.startsWith(constants[i]) || constants[i].startsWith(other)));
  });
  const parsable = parsers.filter((p) => !p.skipped);
  if (parsable.length) {
    const sealed = `${ctx.programName}Instruction`;
    const discConst = (p: ParserEntry) => `${screaming(p.ix.name)}_DISCRIMINATOR`;
    const discKotlin = (p: ParserEntry) => `DataWriter().also { w -> ${p.discStmts!.join('; ')} }.toByteArray()`;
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
    const unmarked = parsers.filter((p) => !p.discHex).map((p) => p.ix.name);
    const parserBody = `/** A decoded ${ctx.program.name} instruction: which one it is, its accounts by name and its arguments. */
sealed class ${sealed} {
    /** Builds this instruction with the generated builder: the accounts and flags are those the IDL describes. */
    abstract fun toInstruction(programId: SolanaPublicKey = ${ctx.programObject}.PROGRAM_ID): TransactionInstruction

${variants.join('\n\n')}
}

/**
 * Decodes [instruction] if it belongs to the program (by default [${ctx.programObject}.PROGRAM_ID]) and its data
 * starts with the discriminator of one of its instructions, else returns null. What was read must give back the same
 * data bytes and there must be enough accounts, so a lucky prefix is not enough. Accounts that the IDL does not name are
 * ignored, and signer or writable flags that differ from the IDL are not reported: check [instruction] itself for those.${skipped.length ? `\n *\n * Not recognized (no leading discriminator or one that starts like another, several remaining-account lists, or left-out\n * optional accounts that would be ambiguous): ${skipped.join(', ')}.` : ''}${unmarked.length ? `\n * Nothing marks the data of ${unmarked.join(', ')}: it may look like another instruction.` : ''}
 */
fun parse${ctx.programName}Instruction(
    instruction: TransactionInstruction,
    programId: SolanaPublicKey = ${ctx.programObject}.PROGRAM_ID,
): ${sealed}? {
    if (!instruction.programId.bytes.contentEquals(programId.bytes)) return null
    val parsed = PARSERS.firstNotNullOfOrNull { parse -> parse(instruction.data, instruction.accounts, programId) } ?: return null
    val sameData = runCatching { parsed.toInstruction(programId).data.contentEquals(instruction.data) }.getOrDefault(false)
    return parsed.takeIf { sameData }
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
  ctx.shadowed = new Set();
}
