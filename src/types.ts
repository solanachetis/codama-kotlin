import type { RenderContext } from './context.js';
import { idlKind } from './fromV2.js';
import { ident, kdoc, ktString, pascal, screaming } from './naming.js';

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
  i64: { kt: 'Long', size: 8, lit: (n) => (`${n}` === '-9223372036854775808' ? 'Long.MIN_VALUE' : `${n}L`) },
  i128: { kt: 'BigInteger', size: 16, lit: (n) => `BigInteger("${n}")` },
  shortU16: { kt: 'UShort', size: 2, lit: (n) => `${n}u` },
  f32: { kt: 'Float', size: 4, lit: (n) => `${n}f` },
  f64: { kt: 'Double', size: 8, lit: (n) => (/^-?\d+$/.test(`${n}`) ? `${n}.0` : `${n}`) },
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

/** Formats written the same way in both byte orders: their runtime functions take no `bigEndian`. */
const noEndian = (node: any): boolean => /^([ui]8|shortU16)$/.test(node.format);
const writeNum = (node: any, expr: string): string => `w.${node.format}(${expr}${noEndian(node) ? '' : `, bigEndian = ${be(node)}`})`;
const readNum = (node: any): string => `r.${node.format}(${noEndian(node) ? '' : `bigEndian = ${be(node)}`})`;

/** The number of items or bytes, as a prefix of this format. Checked when the prefix may be too small for it. */
function lengthOf(ctx: RenderContext, prefix: any, expr: string): string {
  const max = ({ u8: 0xff, i8: 0x7f, u16: 0xffff, i16: 0x7fff, shortU16: 0xffff } as Record<string, number>)[prefix.format];
  return `${max ? `w.fits(${expr}.size, ${max})` : `${expr}.size`}.to${num(ctx, prefix).kt}()`;
}

/** A length or a tag read back as an Int. A u64 may not fit: cutting it would read something else than the program does. */
export const readInt = (node: any): string => {
  if (/128$/.test(node.format)) return `${readNum(node)}.intValueExact()`;
  return /64$/.test(node.format) ? `java.lang.Math.toIntExact(${readNum(node)}.toLong())` : `${readNum(node)}.toInt()`;
};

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
      if (type.format === 'shortU16') ctx.unsupported.push('fixed size of shortU16');
      return num(ctx, type).size;
    case 'publicKeyTypeNode':
      return 32;
    case 'booleanTypeNode':
      return num(ctx, type.size).size;
    case 'fixedSizeTypeNode':
      return type.size;
    case 'definedTypeLinkNode': {
      const t = ctx.linkedType(type);
      if (t.kind === 'enumTypeNode' && !hasData(t)) return num(ctx, enumSize(t)).size;
      return fixedSize(ctx, t);
    }
    default:
      ctx.unsupported.push(`fixed size of ${idlKind(type)}`);
      return 0;
  }
}

/** Kotlin type for a Codama type node. `hint` names inline structs. */
export function ktType(ctx: RenderContext, type: any, hint: string): string {
  switch (type.kind) {
    case 'numberTypeNode':
      return ctx.std(num(ctx, type).kt);
    case 'publicKeyTypeNode':
      return ctx.std('SolanaPublicKey');
    case 'booleanTypeNode':
      return ctx.std('Boolean');
    case 'stringTypeNode':
      return ctx.std('String');
    case 'bytesTypeNode':
      return ctx.std('ByteArray');
    case 'sizePrefixTypeNode':
      return ktType(ctx, type.type, hint);
    case 'fixedSizeTypeNode':
      return ktType(ctx, type.type, hint);
    case 'optionTypeNode': {
      const item = ktType(ctx, type.item, hint);
      // Kotlin has one null: it cannot tell "none" from "some(none)".
      if (item.endsWith('?')) ctx.unsupported.push('option directly inside an option');
      return `${item}?`;
    }
    case 'arrayTypeNode':
      return `${ctx.std('List')}<${ktType(ctx, type.item, hint + 'Item')}>`;
    case 'definedTypeLinkNode':
      ctx.linkedType(type);
      return ctx.typeName(type.name);
    case 'structTypeNode': {
      const name = pascal(type.nameHint ?? hint);
      const known = ctx.inlineStructs.find((s) => s.name === name);
      if (!known && !ctx.definedTypes.has(name) && ![...ctx.definedTypes.keys()].some((n) => pascal(n) === name)) {
        ctx.inlineStructs.push({ name, struct: type });
      } else if (!known || JSON.stringify(known.struct) !== JSON.stringify(type)) {
        ctx.unsupported.push(`two different types named ${name}`);
      }
      return ctx.typeName(name);
    }
    default:
      ctx.unsupported.push(`type ${idlKind(type)}`);
      return 'Any';
  }
}

/** Kotlin statements that write `expr` (of `type`) into writer `w`. */
export function writeStmts(ctx: RenderContext, type: any, expr: string, hint: string): string[] {
  switch (type.kind) {
    case 'numberTypeNode': {
      num(ctx, type);
      return [writeNum(type, expr)];
    }
    case 'publicKeyTypeNode':
      return [`w.bytes(${expr}.bytes)`];
    case 'booleanTypeNode':
      return [writeNum(type.size, `if (${expr}) ${num(ctx, type.size).lit(1)} else ${num(ctx, type.size).lit(0)}`)];
    case 'stringTypeNode':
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
        writeNum(p, lengthOf(ctx, p, v)),
        `w.bytes(${v})`,
      ];
    }
    case 'fixedSizeTypeNode': {
      if (type.type.kind !== 'bytesTypeNode') {
        ctx.unsupported.push(`fixed size of ${idlKind(type.type)}`);
        return [];
      }
      const v = ctx.freshVar();
      return [`val ${v} = ${expr}`, `require(${v}.size == ${type.size}) { "expected ${type.size} bytes" }`, `w.bytes(${v})`];
    }
    case 'optionTypeNode': {
      const p = type.prefix;
      const tagW = (n: number) => writeNum(p, num(ctx, p).lit(n));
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
        out.push(writeNum(c.prefix, lengthOf(ctx, c.prefix, expr)));
      } else if (c.kind === 'fixedCountNode') {
        out.push(`require(${expr}.size == ${c.value}) { "expected ${c.value} items" }`);
      } else if (c.kind !== 'remainderCountNode') {
        ctx.unsupported.push(`array count ${c.kind}`);
      }
      out.push(`for (${v} in ${expr}) { ${writeStmts(ctx, type.item, v, hint + 'Item').join('; ')} }`);
      return out;
    }
    case 'definedTypeLinkNode': {
      const t = ctx.linkedType(type);
      if (isPlainEnumLink(ctx, type)) {
        return [writeNum(enumSize(t), `${expr}.ordinal.to${num(ctx, enumSize(t)).kt}()`)];
      }
      return [`${expr}.write(w)`];
    }
    case 'structTypeNode':
      ktType(ctx, type, hint);
      return [`${expr}.write(w)`];
    default:
      ctx.unsupported.push(`write ${idlKind(type)}`);
      return [`TODO("${type.kind}")`];
  }
}

/** Kotlin expression that reads a value of `type` from reader `r`. */
export function readExpr(ctx: RenderContext, type: any, hint: string): string {
  switch (type.kind) {
    case 'numberTypeNode': {
      num(ctx, type);
      return readNum(type);
    }
    case 'publicKeyTypeNode':
      return `${ctx.std('SolanaPublicKey')}(r.bytes(32))`;
    case 'booleanTypeNode':
      // Only 1 is true, as the spec says.
      return /128$/.test(type.size.format) ? `(${readNum(type.size)} == BigInteger.ONE)` : `(${readNum(type.size)}.toLong() == 1L)`;
    case 'stringTypeNode':
      return 'r.remaining().decodeToString(throwOnInvalidSequence = true)';
    case 'bytesTypeNode':
      return 'r.remaining()';
    case 'sizePrefixTypeNode': {
      const p = type.prefix;
      const bytes = `r.bytes(${readInt(p)})`;
      if (type.type.kind === 'bytesTypeNode') return bytes;
      if (type.type.kind === 'stringTypeNode') return `${bytes}.decodeToString(throwOnInvalidSequence = true)`;
      return `DataReader(${bytes}).let { r -> ${readExpr(ctx, type.type, hint)} }`;
    }
    case 'fixedSizeTypeNode':
      if (type.type.kind !== 'bytesTypeNode') ctx.unsupported.push(`fixed size of ${idlKind(type.type)}`);
      return `r.bytes(${type.size})`;
    case 'optionTypeNode': {
      const p = type.prefix;
      const none = type.fixed ? `{ r.skip(${fixedSize(ctx, type.item)}); null }` : 'null';
      return `when (val tag = ${readInt(p)}) { 0 -> ${none}; 1 -> ${readExpr(ctx, type.item, hint)}; else -> error("wrong option tag $tag") }`;
    }
    case 'arrayTypeNode': {
      const c = type.count;
      const item = readExpr(ctx, type.item, hint + 'Item');
      if (c.kind === 'fixedCountNode') return `${ctx.std('List')}(${c.value}) { ${item} }`;
      if (c.kind === 'prefixedCountNode') return `${ctx.std('List')}(${readInt(c.prefix)}) { ${item} }`;
      return `buildList { while (r.hasRemaining()) add(${item}) }`;
    }
    case 'definedTypeLinkNode': {
      const t = ctx.linkedType(type);
      if (isPlainEnumLink(ctx, type)) {
        return `${ctx.typeName(type.name)}.entries[${readInt(enumSize(t))}]`;
      }
      return `${ctx.typeName(type.name)}.read(r)`;
    }
    case 'structTypeNode':
      return `${ktType(ctx, type, hint)}.read(r)`;
    default:
      ctx.unsupported.push(`read ${idlKind(type)}`);
      return `TODO("${type.kind}")`;
  }
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Hex(text: string): string | null {
  let n = 0n;
  for (const c of text) {
    const digit = BASE58.indexOf(c);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  const digits = n ? n.toString(16) : '';
  // Each leading "1" is a zero byte.
  return '00'.repeat(/^1*/.exec(text)![0].length) + (digits.length % 2 ? '0' : '') + digits;
}

/** The bytes of a `bytesValueNode`, in hex, or null if they cannot be read. */
export function bytesHex(value: any): string | null {
  switch (value.encoding) {
    case 'base16':
      return /^([0-9a-f]{2})*$/i.test(value.data) ? value.data : null;
    case 'base58':
      return base58Hex(value.data);
    case 'base64':
      return Buffer.from(value.data, 'base64').toString('hex');
    case 'utf8':
      return Buffer.from(value.data, 'utf8').toString('hex');
    default:
      return null;
  }
}

/** The bytes of a number, in hex. */
function numberHex(type: any, value: any): string {
  const { size } = NUM[type.format];
  if (type.format === 'shortU16') {
    const bytes: number[] = [];
    let rest = Number(value);
    for (; rest > 0x7f; rest >>= 7) bytes.push((rest & 0x7f) | 0x80);
    return Buffer.from([...bytes, rest]).toString('hex');
  }
  let bytes = Buffer.alloc(size);
  if (type.format === 'f32') bytes.writeFloatBE(Number(value));
  else if (type.format === 'f64') bytes.writeDoubleBE(Number(value));
  else bytes = Buffer.from(BigInt.asUintN(8 * size, BigInt(value)).toString(16).padStart(2 * size, '0'), 'hex');
  return (type.endian === 'be' ? bytes : bytes.reverse()).toString('hex');
}

/** The bytes that `writeStmts` writes for a constant, in hex, or null if the value does not fit the type. */
export function constantHex(ctx: RenderContext, type: any, value: any): string | null {
  switch (type.kind) {
    case 'numberTypeNode':
      return value.kind === 'numberValueNode' ? numberHex(type, value.number) : null;
    case 'booleanTypeNode':
      return value.kind === 'booleanValueNode' ? numberHex(type.size, value.boolean ? 1 : 0) : null;
    case 'publicKeyTypeNode':
      return value.kind === 'publicKeyValueNode' ? base58Hex(value.publicKey) : null;
    case 'stringTypeNode':
      return value.kind === 'stringValueNode' ? Buffer.from(value.string, 'utf8').toString('hex') : null;
    case 'bytesTypeNode':
      return value.kind === 'bytesValueNode' ? (bytesHex(value)?.toLowerCase() ?? null) : null;
    case 'fixedSizeTypeNode':
      return constantHex(ctx, type.type, value);
    case 'sizePrefixTypeNode': {
      const bytes = constantHex(ctx, type.type, value);
      return bytes === null ? null : numberHex(type.prefix, bytes.length / 2) + bytes;
    }
    case 'optionTypeNode': {
      if (value.kind === 'noneValueNode') return numberHex(type.prefix, 0) + '00'.repeat(type.fixed ? fixedSize(ctx, type.item) : 0);
      const bytes = constantHex(ctx, type.item, value);
      return bytes === null ? null : numberHex(type.prefix, 1) + bytes;
    }
    case 'definedTypeLinkNode': {
      if (value.kind !== 'enumValueNode' || !isPlainEnumLink(ctx, type)) return null;
      const enumType = ctx.linkedType(type);
      const index = enumType.variants.findIndex((v: any) => v.name === value.variant);
      return index < 0 ? null : numberHex(enumSize(enumType), index);
    }
    default:
      return null;
  }
}

export function valueLiteral(ctx: RenderContext, value: any, type: any): string | null {
  switch (value.kind) {
    case 'numberValueNode':
      return type.kind === 'numberTypeNode' ? num(ctx, type).lit(value.number) : null;
    case 'enumValueNode':
      return isPlainEnumLink(ctx, type) && !value.value ? `${ctx.typeName(type.name)}.${screaming(value.variant)}` : null;
    case 'noneValueNode':
      return 'null';
    case 'publicKeyValueNode':
      return `SolanaPublicKey.from("${value.publicKey}")`;
    case 'booleanValueNode':
      return `${value.boolean}`;
    case 'stringValueNode':
      return ktString(value.string);
    case 'bytesValueNode': {
      const data = bytesHex(value);
      if (data === null) ctx.unsupported.push(`bytes value encoding ${value.encoding}`);
      let inner = type;
      while (inner.kind === 'sizePrefixTypeNode' || inner.kind === 'optionTypeNode') inner = inner.type ?? inner.item;
      // It would have to be padded or cut.
      if (data !== null && inner.kind === 'fixedSizeTypeNode' && data.length !== 2 * inner.size) {
        ctx.unsupported.push(`bytes value of ${data.length / 2} bytes for a fixed size of ${inner.size}`);
      }
      return data === null ? null : `hex("${data}")`;
    }
    default:
      return null;
  }
}

const constantName = (f: any): string => screaming(f.name.replace(/`/g, ''));

/** Compares a constant field with what was read. Arrays of bytes need `contentEquals`: `==` compares references. */
const sameValue = (read: string, f: any): string =>
  f.constantType === 'ByteArray' ? `${read}.contentEquals(${f.omitted})` : `${read} == ${constantName(f)}`;

export function structClass(
  ctx: RenderContext,
  name: string,
  struct: any,
  docs: readonly string[] | undefined,
  extra = '',
): string {
  const constant = (f: any): string => {
    const value = valueLiteral(ctx, f.defaultValue, f.type);
    if (value === null) ctx.unsupported.push(`constant ${idlKind(f.defaultValue)} (${name}.${f.name})`);
    return value ?? 'null';
  };
  const fields = struct.fields.map((f: any) => ({
    name: ident(f.name),
    type: f.type,
    omitted: isOmitted(f) ? constant(f) : null,
    kt: isOmitted(f) ? null : ktType(ctx, f.type, name + pascal(f.name)),
    constantType: isOmitted(f) ? ktType(ctx, f.type, name + pascal(f.name)) : null,
    docs: f.docs,
  }));
  const kept = fields.filter((f: any) => f.omitted === null);
  ctx.checkConstants(name, [...(extra ? ['SIZE'] : []), ...fields.filter((f: any) => f.omitted !== null).map(constantName)]);
  const props = kept.map((f: any) => `${kdoc(f.docs, '    ')}    val ${f.name}: ${f.kt},`).join('\n');
  const writes = fields
    .flatMap((f: any) => writeStmts(ctx, f.type, f.omitted ?? f.name, name + pascal(f.name)))
    .map((l: string) => `        ${l}`)
    .join('\n');
  const reads = fields
    .map((f: any, i: number) =>
      f.omitted !== null
        ? `            require(${sameValue(readExpr(ctx, f.type, name + pascal(f.name)), f)}) { "${name}: wrong ${f.name.replace(/`/g, '')}" }`
        : `            val f${i} = ${readExpr(ctx, f.type, name + pascal(f.name))}`,
    )
    .join('\n');
  const args = fields
    .map((f: any, i: number) => (f.omitted !== null ? null : `${f.name} = f${i}`))
    .filter(Boolean)
    .join(', ');
  const constants = fields
    .filter((f: any) => f.omitted !== null)
    .map((f: any) => `        val ${constantName(f)}: ${f.constantType} get() = ${f.omitted}\n\n`)
    .join('');

  return `${kdoc(docs)}${kept.length ? 'data ' : ''}class ${name}(
${props}
) {
    internal fun write(w: DataWriter) {
${writes}
    }

    fun encode(): ${ctx.std('ByteArray')} = DataWriter().also { write(it) }.toByteArray()

    companion object {
${extra}${constants}        internal fun read(r: DataReader): ${name} {
${reads}
            return ${name}(${args})
        }

        fun decode(data: ${ctx.std('ByteArray')}): ${name} = read(DataReader(data))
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
  ctx.shadowed = new Set(enumType.variants.map((v: any) => pascal(v.name)));
  for (const v of enumType.variants) {
    const vName = pascal(v.name);
    if ([name, 'DataReader', 'DataWriter', 'Companion'].includes(vName)) ctx.unsupported.push(`enum variant named ${v.name} (${name})`);
  }
  const tagW = (i: number) => writeNum(size, num(ctx, size).lit(i));
  // An Int stops before the biggest u32.
  const long = enumType.variants.some((v: any) => v.discriminator > 0x7fffffff);
  const variants = enumType.variants
    .map((v: any, position: number) => {
      const i = v.discriminator ?? position;
      const vName = pascal(v.name);
      if (v.kind === 'enumEmptyVariantTypeNode' || (v.kind === 'enumStructVariantTypeNode' && v.struct?.fields?.length === 0)) {
        return {
          decl: `${kdoc(v.docs, '    ')}    data object ${vName} : ${name}()`,
          write: `is ${vName} -> ${tagW(i)}`,
          read: `${i}${long ? 'L' : ''} -> ${vName}`,
        };
      }
      if (v.kind !== 'enumStructVariantTypeNode') {
        ctx.unsupported.push(`enum variant ${v.kind} (${name}.${v.name})`);
        return null;
      }
      if (v.struct?.kind !== 'structTypeNode') {
        ctx.unsupported.push(`enum variant with ${v.struct?.kind} (${name}.${v.name})`);
        return null;
      }
      for (const f of v.struct.fields.filter(isOmitted)) ctx.unsupported.push(`constant in an enum variant (${name}.${v.name}.${f.name})`);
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
        read: `${i}${long ? 'L' : ''} -> ${vName}(${fields.map((f: any) => `${f.name} = ${readExpr(ctx, f.type, name + vName + pascal(f.name))}`).join(', ')})`,
      };
    })
    .filter(Boolean);

  const code = `${kdoc(docs)}sealed class ${name} {
${variants.map((v: any) => v.decl).join('\n')}

    internal fun write(w: DataWriter) {
        when (this) {
${variants.map((v: any) => `            ${v.write}`).join('\n')}
        }
    }

    fun encode(): ${ctx.std('ByteArray')} = DataWriter().also { write(it) }.toByteArray()

    companion object {
        internal fun read(r: DataReader): ${name} = when (val tag = ${long ? `${readNum(size)}.${/128$/.test(size.format) ? 'longValueExact' : 'toLong'}()` : readInt(size)}) {
${variants.map((v: any) => `            ${v.read}`).join('\n')}
            else -> error("${name}: unknown variant $tag")
        }

        fun decode(data: ${ctx.std('ByteArray')}): ${name} = read(DataReader(data))
    }
}
`;
  ctx.shadowed = new Set();
  return code;
}
