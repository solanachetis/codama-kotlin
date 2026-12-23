/** A node in the shape the renderer works with: the one of Codama 1.x (see fromV2.ts), which Codama 2 has no types for. */
export interface RendererNode {
  readonly kind: string;
  readonly name: string;
  readonly docs?: readonly string[];
  readonly [attribute: string]: any;
}

export interface RendererRoot {
  readonly program: RendererNode;
  readonly additionalPrograms?: readonly RendererNode[];
}

/** Lists that Codama 1.x leaves out of the JSON when they are empty. */
const LISTS: Record<string, readonly string[]> = {
  programNode: ['accounts', 'instructions', 'definedTypes', 'errors', 'pdas'],
  instructionNode: ['accounts', 'arguments'],
  structTypeNode: ['fields'],
  enumTypeNode: ['variants'],
  tupleTypeNode: ['items'],
  pdaNode: ['seeds'],
  pdaValueNode: ['seeds'],
};

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null;

function simplify(node: any): any {
  if (Array.isArray(node)) return node.map(simplify);
  if (!isObject(node)) return node;
  const out: any = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, simplify(value)]));
  for (const key of LISTS[out.kind] ?? []) out[key] ??= [];

  switch (out.kind) {
    // These wrappers only say how to display a number: the bytes are the number's.
    case 'amountTypeNode':
    case 'dateTimeTypeNode':
    case 'solAmountTypeNode':
      return out.number;
    // Kotlin has no tuples: same bytes as a struct with numbered fields.
    case 'tupleTypeNode':
      return {
        kind: 'structTypeNode',
        fields: out.items.map((type: any, i: number) => ({ kind: 'structFieldTypeNode', name: `field${i}`, type })),
      };
    case 'enumTupleVariantTypeNode': {
      const { tuple, ...rest } = out;
      return tuple?.kind === 'structTypeNode' ? { ...rest, kind: 'enumStructVariantTypeNode', struct: tuple } : out;
    }
    default:
      return out;
  }
}

/** Names the struct found inside an alias after the alias, so every use of the alias shares one class. */
function nameInlineStruct(type: any, name: string): void {
  if (type.kind === 'structTypeNode') type.nameHint = name;
  else if (type.kind === 'arrayTypeNode') nameInlineStruct(type.item, `${name}Item`);
  else if (type.kind === 'optionTypeNode') nameInlineStruct(type.item, name);
  else if (type.kind === 'sizePrefixTypeNode' || type.kind === 'fixedSizeTypeNode') nameInlineStruct(type.type, name);
}

/** Replaces links to types that are neither a struct nor an enum by the type itself. */
function inlineAliases(program: any): any {
  const aliases = new Map<string, any>();
  for (const t of program.definedTypes) {
    if (t.type.kind === 'structTypeNode' || t.type.kind === 'enumTypeNode') continue;
    nameInlineStruct(t.type, t.name);
    aliases.set(t.name, t.type);
  }
  if (!aliases.size) return program;

  const replace = (node: any, open: readonly string[]): any => {
    if (Array.isArray(node)) return node.map((n) => replace(n, open));
    if (!isObject(node)) return node;
    if (node.kind === 'definedTypeLinkNode' && !node.program && aliases.has(node.name) && !open.includes(node.name)) {
      return replace(aliases.get(node.name), [...open, node.name]);
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, replace(value, open)]));
  };
  return replace(program, []);
}

/** The same IDL written with fewer kinds of nodes, so the renderer has fewer cases to know. The input is not changed. */
export function normalizeRoot(root: RendererRoot): RendererRoot {
  const simple = simplify(root);
  return {
    ...simple,
    program: inlineAliases(simple.program),
    additionalPrograms: (simple.additionalPrograms ?? []).map(inlineAliases),
  };
}
