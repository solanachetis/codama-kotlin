import type { RenderContext } from './context.js';
import { ident, kdoc, pascal, screaming } from './naming.js';

export interface NumSpec {
  readonly kt: string;
  readonly size: number;
  readonly lit: (n: number | bigint | string) => string;
}

export const NUM: Record<string, NumSpec> = {
  u8: { kt: 'UByte', size: 1, lit: (n) => `${n}u` },
  u16: { kt: 'UShort', size: 2, lit: (n) => `${n}u` },
  u32: { kt: 'UInt', size: 4, lit: (n) => `${n}u` },
  u64: { kt: 'ULong', size: 8, lit: (n) => `${n}uL` },
  u128: { kt: 'BigInteger', size: 16, lit: (n) => `BigInteger("${n}")` },
  i8: { kt: 'Byte', size: 1, lit: (n) => `${n}` },
  i16: { kt: 'Short', size: 2, lit: (n) => `${n}` },
  i32: { kt: 'Int', size: 4, lit: (n) => `${n}` },
  i64: { kt: 'Long', size: 8, lit: (n) => `${n}L` },
  i128: { kt: 'BigInteger', size: 16, lit: (n) => `BigInteger("${n}")` },
  f32: { kt: 'Float', size: 4, lit: (n) => `${n}f` },
  f64: { kt: 'Double', size: 8, lit: (n) => `${n}` },
};

export function num(ctx: RenderContext, node: any): NumSpec {
  const n = NUM[node.format];
  if (!n) {
    ctx.unsupported.push(`number format ${node.format}`);
    return NUM.u64;
  }
  return n;
}

export const be = (node: any): string => (node.endian === 'be' ? 'true' : 'false');

export const hasData = (enumType: any): boolean =>
  enumType.variants.some((v: any) => v.kind !== 'enumEmptyVariantTypeNode');

export const enumSize = (enumType: any): any =>
  enumType.size || { kind: 'numberTypeNode', format: 'u8', endian: 'le' };

export function isPlainEnumLink(ctx: RenderContext, type: any): boolean {
  if (type.kind !== 'definedTypeLinkNode') return false;
  const dt = ctx.definedTypes.get(type.name);
  if (!dt) return false;
  return dt.type.kind === 'enumTypeNode' && !hasData(dt.type);
}

export const isOmitted = (f: any): boolean =>
  f.defaultValueStrategy === 'omitted' && Boolean(f.defaultValue);

export function fixedSize(ctx: RenderContext, type: any): number {
  switch (type.kind) {
    case 'numberTypeNode':
      return num(ctx, type).size;
    case 'publicKeyTypeNode':
      return 32;
    case 'booleanTypeNode':
      return num(ctx, type.size).size;
    case 'fixedSizeTypeNode':
      return type.size;
    case 'definedTypeLinkNode': {
      const t = ctx.definedTypes.get(type.name)!.type;
      if (t.kind === 'enumTypeNode' && !hasData(t)) return num(ctx, enumSize(t)).size;
      return fixedSize(ctx, t);
    }
    default:
      ctx.unsupported.push(`fixed size of ${type.kind}`);
      return 0;
  }
}

/** Kotlin type for a Codama type node. `hint` names inline structs. */
export function ktType(ctx: RenderContext, type: any, hint: string): string {
  switch (type.kind) {
    case 'numberTypeNode':
      return num(ctx, type).kt;
    case 'publicKeyTypeNode':
      return 'SolanaPublicKey';
    case 'booleanTypeNode':
      return 'Boolean';
    case 'stringTypeNode':
      return 'String';
    case 'bytesTypeNode':
      return 'ByteArray';
    case 'sizePrefixTypeNode':
      return ktType(ctx, type.type, hint);
    case 'fixedSizeTypeNode':
      return ktType(ctx, type.type, hint);
    case 'optionTypeNode':
      return `${ktType(ctx, type.item, hint)}?`;
    case 'arrayTypeNode':
      return `List<${ktType(ctx, type.item, hint + 'Item')}>`;
    case 'definedTypeLinkNode':
      return pascal(type.name);
    case 'structTypeNode': {
      const name = pascal(hint);
      if (!ctx.inlineStructs.find((s) => s.name === name)) {
        ctx.inlineStructs.push({ name, struct: type });
      }
      return name;
    }
    default:
      ctx.unsupported.push(`type ${type.kind}`);
      return 'Any';
  }
}

/** Kotlin statements that write `expr` (of `type`) into writer `w`. */
export function writeStmts(ctx: RenderContext, type: any, expr: string, hint: string): string[] {
  switch (type.kind) {
    case 'numberTypeNode': {
      num(ctx, type);
      return [`w.${type.format}(${expr}${type.format.match(/^[ui]8$/) ? '' : ', bigEndian = ' + be(type)})`];
    }
    case 'publicKeyTypeNode':
      return [`w.bytes(${expr}.bytes)`];
    case 'booleanTypeNode':
      return [`w.${type.size.format}(if (${expr}) ${num(ctx, type.size).lit(1)} else ${num(ctx, type.size).lit(0)})`];
    case 'stringTypeNode':
      if (type.encoding !== 'utf8') ctx.unsupported.push(`string encoding ${type.encoding}`);
      return [`w.bytes(${expr}.encodeToByteArray())`];
    case 'bytesTypeNode':
      return [`w.bytes(${expr})`];
    case 'sizePrefixTypeNode': {
      const v = ctx.freshVar();
      const p = type.prefix;
      let encoded: string;
      if (type.type.kind === 'bytesTypeNode') encoded = expr;
      else if (type.type.kind === 'stringTypeNode') encoded = `${expr}.encodeToByteArray()`;
      else encoded = `DataWriter().also { w -> ${writeStmts(ctx, type.type, expr, hint).join('; ')} }.toByteArray()`;
      return [
        `val ${v} = ${encoded}`,
        `w.${p.format}(${v}.size.to${num(ctx, p).kt}()${p.format.match(/^[ui]8$/) ? '' : ', bigEndian = ' + be(p)})`,
        `w.bytes(${v})`,
      ];
    }
    case 'fixedSizeTypeNode': {
      if (type.type.kind !== 'bytesTypeNode') {
        ctx.unsupported.push(`fixed size of ${type.type.kind}`);
        return [];
      }
      const v = ctx.freshVar();
      return [`val ${v} = ${expr}`, `require(${v}.size == ${type.size}) { "expected ${type.size} bytes" }`, `w.bytes(${v})`];
    }
    case 'optionTypeNode': {
      const p = type.prefix;
      const tagW = (n: number) =>
        `w.${p.format}(${num(ctx, p).lit(n)}${p.format.match(/^[ui]8$/) ? '' : ', bigEndian = ' + be(p)})`;
      const v = ctx.freshVar();
      const none = [tagW(0)];
      if (type.fixed) none.push(`w.zeros(${fixedSize(ctx, type.item)})`);
      return [
        `val ${v} = ${expr}`,
        `if (${v} == null) { ${none.join('; ')} } else { ${[tagW(1), ...writeStmts(ctx, type.item, v, hint)].join('; ')} }`,
      ];
    }
    case 'arrayTypeNode': {
      const v = ctx.freshVar();
      const out: string[] = [];
      const c = type.count;
      if (c.kind === 'prefixedCountNode') {
        out.push(
          `w.${c.prefix.format}(${expr}.size.to${num(ctx, c.prefix).kt}()${c.prefix.format.match(/^[ui]8$/) ? '' : ', bigEndian = ' + be(c.prefix)})`,
        );
      } else if (c.kind === 'fixedCountNode') {
        out.push(`require(${expr}.size == ${c.value}) { "expected ${c.value} items" }`);
      } else if (c.kind !== 'remainderCountNode') {
        ctx.unsupported.push(`array count ${c.kind}`);
      }
      out.push(`for (${v} in ${expr}) { ${writeStmts(ctx, type.item, v, hint + 'Item').join('; ')} }`);
      return out;
    }
    case 'definedTypeLinkNode': {
      const t = ctx.definedTypes.get(type.name)!.type;
      if (isPlainEnumLink(ctx, type)) {
        return [`w.${enumSize(t).format}(${expr}.ordinal.to${num(ctx, enumSize(t)).kt}())`];
      }
      return [`${expr}.write(w)`];
    }
    case 'structTypeNode':
      ktType(ctx, type, hint);
      return [`${expr}.write(w)`];
    default:
      ctx.unsupported.push(`write ${type.kind}`);
      return [`TODO("${type.kind}")`];
  }
}

/** Kotlin expression that reads a value of `type` from reader `r`. */
export function readExpr(ctx: RenderContext, type: any, hint: string): string {
  switch (type.kind) {
    case 'numberTypeNode': {
      num(ctx, type);
      return `r.${type.format}(${type.format.match(/^[ui]8$/) ? '' : 'bigEndian = ' + be(type)})`;
    }
    case 'publicKeyTypeNode':
      return 'SolanaPublicKey(r.bytes(32))';
    case 'booleanTypeNode':
      return `(r.${type.size.format}().toLong() != 0L)`;
    case 'stringTypeNode':
      return 'r.remaining().decodeToString(throwOnInvalidSequence = true)';
    case 'bytesTypeNode':
      return 'r.remaining()';
    case 'sizePrefixTypeNode': {
      const p = type.prefix;
      return `r.bytes(r.${p.format}(${p.format.match(/^[ui]8$/) ? '' : 'bigEndian = ' + be(p)}).toInt())${type.type.kind === 'stringTypeNode' ? '.decodeToString(throwOnInvalidSequence = true)' : ''}`;
    }
    case 'fixedSizeTypeNode':
      if (type.type.kind !== 'bytesTypeNode') ctx.unsupported.push(`fixed size of ${type.type.kind}`);
      return `r.bytes(${type.size})`;
    case 'optionTypeNode': {
      const p = type.prefix;
      const skip = type.fixed ? `r.skip(${fixedSize(ctx, type.item)}); ` : '';
      return `(if (r.${p.format}(${p.format.match(/^[ui]8$/) ? '' : 'bigEndian = ' + be(p)}).toLong() == 0L) { ${skip}null } else ${readExpr(ctx, type.item, hint)})`;
    }
    case 'arrayTypeNode': {
      const c = type.count;
      const item = readExpr(ctx, type.item, hint + 'Item');
      if (c.kind === 'fixedCountNode') return `List(${c.value}) { ${item} }`;
      if (c.kind === 'prefixedCountNode') return `List(r.${c.prefix.format}().toInt()) { ${item} }`;
      return `buildList { while (r.hasRemaining()) add(${item}) }`;
    }
    case 'definedTypeLinkNode': {
      const t = ctx.definedTypes.get(type.name)!.type;
      if (isPlainEnumLink(ctx, type)) {
        return `${pascal(type.name)}.entries[r.${enumSize(t).format}().toInt()]`;
      }
      return `${pascal(type.name)}.read(r)`;
    }
    case 'structTypeNode':
      return `${ktType(ctx, type, hint)}.read(r)`;
    default:
      ctx.unsupported.push(`read ${type.kind}`);
      return `TODO("${type.kind}")`;
  }
}

export function valueLiteral(ctx: RenderContext, value: any, type: any): string | null {
  switch (value.kind) {
    case 'numberValueNode':
      return type.kind === 'numberTypeNode' ? num(ctx, type).lit(value.number) : `${value.number}`;
    case 'noneValueNode':
      return 'null';
    case 'publicKeyValueNode':
      return `SolanaPublicKey.from("${value.publicKey}")`;
    case 'booleanValueNode':
      return `${value.boolean}`;
    case 'stringValueNode':
      return JSON.stringify(value.string);
    case 'bytesValueNode':
      if (value.encoding !== 'base16') {
        ctx.unsupported.push(`bytes value encoding ${value.encoding}`);
        return null;
      }
      return `hex("${value.data}")`;
    default:
      return null;
  }
}

export function structClass(
  ctx: RenderContext,
  name: string,
  struct: any,
  docs: readonly string[] | undefined,
  extra = '',
): string {
  const fields = struct.fields.map((f: any) => ({
    name: ident(f.name),
    type: f.type,
    omitted: isOmitted(f) ? valueLiteral(ctx, f.defaultValue, f.type) : null,
    kt: isOmitted(f) ? null : ktType(ctx, f.type, name + pascal(f.name)),
    docs: f.docs,
  }));
  const kept = fields.filter((f: any) => f.omitted === null);
  const props = kept.map((f: any) => `${kdoc(f.docs, '    ')}    val ${f.name}: ${f.kt},`).join('\n');
  const writes = fields
    .flatMap((f: any) => writeStmts(ctx, f.type, f.omitted ?? f.name, name + pascal(f.name)))
    .map((l: string) => `        ${l}`)
    .join('\n');
  const reads = fields
    .map((f: any, i: number) =>
      f.omitted !== null
        ? `            require(${readExpr(ctx, f.type, name + pascal(f.name))}.contentEquals(${f.omitted})) { "${name}: wrong ${f.name.replace(/`/g, '')}" }`
        : `            val f${i} = ${readExpr(ctx, f.type, name + pascal(f.name))}`,
    )
    .join('\n');
  const args = fields
    .map((f: any, i: number) => (f.omitted !== null ? null : `${f.name} = f${i}`))
    .filter(Boolean)
    .join(', ');
  const constants = fields
    .filter((f: any) => f.omitted !== null)
    .map((f: any) => `        val ${screaming(f.name.replace(/`/g, ''))}: ByteArray get() = ${f.omitted}\n\n`)
    .join('');

  return `${kdoc(docs)}${kept.length ? 'data ' : ''}class ${name}(
${props}
) {
    internal fun write(w: DataWriter) {
${writes}
    }

    fun encode(): ByteArray = DataWriter().also { write(it) }.toByteArray()

    companion object {
${extra}${constants}        internal fun read(r: DataReader): ${name} {
${reads}
            return ${name}(${args})
        }

        fun decode(data: ByteArray): ${name} = read(DataReader(data))
    }
}
`;
}

export function sealedEnum(
  ctx: RenderContext,
  name: string,
  enumType: any,
  docs: readonly string[] | undefined,
): string {
  const size = enumSize(enumType);
  const tagW = (i: number) =>
    `w.${size.format}(${num(ctx, size).lit(i)}${size.format.match(/^[ui]8$/) ? '' : ', bigEndian = ' + be(size)})`;
  const variants = enumType.variants
    .map((v: any, i: number) => {
      const vName = pascal(v.name);
      if (v.kind === 'enumEmptyVariantTypeNode') {
        return {
          decl: `${kdoc(v.docs, '    ')}    data object ${vName} : ${name}()`,
          write: `is ${vName} -> ${tagW(i)}`,
          read: `${i} -> ${vName}`,
        };
      }
      if (v.kind !== 'enumStructVariantTypeNode') {
        ctx.unsupported.push(`enum variant ${v.kind} (${name}.${v.name})`);
        return null;
      }
      const fields = v.struct.fields.map((f: any) => ({
        name: ident(f.name),
        type: f.type,
        kt: ktType(ctx, f.type, name + vName + pascal(f.name)),
        docs: f.docs,
      }));
      const writes = [
        tagW(i),
        ...fields.flatMap((f: any) => writeStmts(ctx, f.type, f.name, name + vName + pascal(f.name))),
      ];
      return {
        decl: `${kdoc(v.docs, '    ')}    data class ${vName}(${fields.map((f: any) => `val ${f.name}: ${f.kt}`).join(', ')}) : ${name}()`,
        write: `is ${vName} -> { ${writes.join('; ')} }`,
        read: `${i} -> ${vName}(${fields.map((f: any) => `${f.name} = ${readExpr(ctx, f.type, name + vName + pascal(f.name))}`).join(', ')})`,
      };
    })
    .filter(Boolean);

  return `${kdoc(docs)}sealed class ${name} {
${variants.map((v: any) => v.decl).join('\n')}

    internal fun write(w: DataWriter) {
        when (this) {
${variants.map((v: any) => `            ${v.write}`).join('\n')}
        }
    }

    fun encode(): ByteArray = DataWriter().also { write(it) }.toByteArray()

    companion object {
        internal fun read(r: DataReader): ${name} = when (val tag = r.${size.format}().toInt()) {
${variants.map((v: any) => `            ${v.read}`).join('\n')}
            else -> error("${name}: unknown variant $tag")
        }

        fun decode(data: ByteArray): ${name} = read(DataReader(data))
    }
}
`;
}
