import type { RendererRoot } from './normalize.js';

/**
 * Every node of the Codama 2.0 spec that is read here, with the attributes that are used, then those that are left out
 * because they do not change the generated code. Anything else is refused: a later 2.x may add something that changes
 * the bytes. `plugins` and `display` may be on any node and never change its meaning.
 */
const NODES: Record<string, readonly [used: string, leftOut?: string]> = {
  rootNode: ['standard version program additionalPrograms'],
  programNode: ['identifier publicKey version docs accounts instructions definedTypes pdas errors', 'events constants'],
  accountNode: ['identifier size docs data', 'pda discriminators'],
  definedTypeNode: ['identifier docs type'],
  errorNode: ['identifier code message docs'],
  pdaNode: ['identifier docs programId seeds'],
  constantPdaSeedNode: ['type value'],
  variablePdaSeedNode: ['identifier docs type'],
  instructionNode: [
    'identifier docs optionalAccountStrategy accounts data remainingAccounts provides',
    'returnData byteDeltas discriminators status subInstructions',
  ],
  instructionAccountNode: ['identifier isWritable isSigner isOptional docs defaultValue', 'accountLink'],
  instructionRemainingAccountsNode: ['identifier isOptional isSigner isWritable docs'],

  integerTypeNode: ['format endian transforms', 'unit'],
  floatTypeNode: ['format endian transforms', 'unit'],
  fixedPointTypeNode: ['number transforms', 'scale base unit'],
  dateTimeTypeNode: ['number transforms', 'ticksPerSecond'],
  durationTypeNode: ['number transforms', 'ticksPerSecond'],
  booleanTypeNode: ['size transforms'],
  bytesTypeNode: ['transforms'],
  stringTypeNode: ['encoding transforms'],
  publicKeyTypeNode: ['transforms', 'accountLink'],
  arrayTypeNode: ['item count transforms'],
  optionTypeNode: ['fixed item prefix transforms'],
  structTypeNode: ['fields transforms'],
  structFieldTypeNode: ['identifier defaultValueStrategy docs type defaultValue'],
  tupleTypeNode: ['items transforms'],
  enumTypeNode: ['variants size transforms'],
  enumVariantTypeNode: ['identifier discriminator docs data'],
  definedTypeLinkNode: ['identifier program transforms'],

  fixedCountNode: ['value'],
  prefixedCountNode: ['prefix'],
  remainderCountNode: [''],
  fixedSizeTransformNode: ['size'],
  sizePrefixTransformNode: ['prefix'],

  integerValueNode: ['value'],
  floatValueNode: ['value'],
  booleanValueNode: ['boolean'],
  stringValueNode: ['string'],
  bytesValueNode: ['data encoding'],
  publicKeyValueNode: ['publicKey', 'identifier'],
  enumValueNode: ['variant enum value'],
  noneValueNode: [''],
  injectedValueNode: ['key fallback'],
  accountValueNode: ['identifier'],
  dataValueNode: ['path'],
  programIdValueNode: [''],
  pdaValueNode: ['pda seeds programId'],
  pdaSeedValueNode: ['identifier value'],
  pdaLinkNode: ['identifier program'],
  programLinkNode: ['identifier'],
};

/**
 * Nodes the renderer has no Kotlin for. Only their kind is passed on: it refuses such a type or constant, and turns
 * such a default into a required parameter.
 */
const OPAQUE = new Set([
  'mapTypeNode', 'setTypeNode', 'remainderOptionTypeNode', 'zeroableOptionTypeNode', 'sentinelCountNode',
  'arrayValueNode', 'constantValueNode', 'mapValueNode', 'setValueNode', 'someValueNode', 'structValueNode', 'tupleValueNode',
  'accountBumpValueNode', 'accountDataValueNode', 'conditionalValueNode', 'identityValueNode', 'payerValueNode',
]);

/** Attributes that only accept a few values. */
const CHOICES: Record<string, readonly unknown[]> = {
  endian: ['le', 'be'],
  optionalAccountStrategy: ['omitted', 'programId'],
  defaultValueStrategy: ['omitted', 'optional'],
  isSigner: [true, false, 'either'],
  isWritable: [true, false],
  isOptional: [true, false],
  fixed: [true, false],
  boolean: [true, false],
};
const FORMATS: Record<string, RegExp> = {
  integerTypeNode: /^([ui](8|16|32|64|128)|shortU16)$/,
  floatTypeNode: /^f(32|64)$/,
};
/** Attributes that hold a number, copied in the Kotlin code. */
const SIZES = new Set(['size', 'code', 'discriminator']);

const INTEGER = /^(0|-?[1-9][0-9]*)$/;
const DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The casing of Codama 2: `transfer_tokens` and `TransferTokens` give `transferTokens`, `getURL` gives `getUrl`. */
export function camelCase(identifier: string): string {
  const words = identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  const joined = words.join('');
  return joined.charAt(0).toLowerCase() + joined.slice(1);
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

const hasPlugin = (node: any, namespace: string): boolean =>
  (node.plugins ?? []).some((plugin: any) => plugin?.namespace === namespace);

/** Types that become a Kotlin class. */
const CLASSES = ['structTypeNode', 'tupleTypeNode', 'enumTypeNode'];

/** The name a node has in the IDL, for the messages: the renderer works with some names that Codama 2 no longer has. */
export const idlKind = (node: any): string => node?.idlKind ?? node?.kind;

class Translator {
  readonly problems = new Set<string>();
  /** The shared types of the program being read, by name, as the IDL writes them. */
  private types: ReadonlyMap<string, any> = new Map();
  /** The name of that program. */
  private program = '';
  /** Identifiers of the nodes around the one being read, from the program down: tells where a problem is. */
  private readonly place: string[] = [];
  /** What the instruction being read provides to the `injectedValueNode`s of its data, or null outside its data. */
  private provided: ReadonlyMap<string, any> | null = null;

  private refuse(problem: string): void {
    this.problems.add(problem);
  }

  private check(node: any): void {
    const [used, leftOut = ''] = NODES[node.kind];
    const known = new Set(['kind', 'plugins', 'display', ...used.split(' '), ...leftOut.split(' ')]);
    for (const [key, value] of Object.entries(node)) {
      if (value === undefined) continue;
      if (!known.has(key)) this.refuse(`attribute ${key} of ${node.kind}`);
      else if (key in CHOICES && !CHOICES[key].includes(value)) this.refuse(`${key} ${JSON.stringify(value)} (${node.kind})`);
      else if (SIZES.has(key) && !isObject(value)) this.whole(value, `${key} of ${node.kind}`);
    }
    if (node.kind in FORMATS && !FORMATS[node.kind].test(node.format)) {
      this.refuse(`number format ${JSON.stringify(node.format)} (${node.kind})`);
    }
  }

  private whole(value: unknown, what: string): void {
    if (!Number.isSafeInteger(value) || (value as number) < 0) this.refuse(`${what}: ${JSON.stringify(value)} is not a size`);
  }

  private name(identifier: unknown, kind: string): string {
    if (typeof identifier === 'string' && IDENTIFIER.test(identifier)) return camelCase(identifier);
    this.refuse(`identifier ${JSON.stringify(identifier)} (${kind})`);
    return 'refused';
  }

  /** A text is a string or a `textNode`, whose plugins may hold translations. */
  private text(value: any, what: string): string {
    const content = value?.kind === 'textNode' ? value.content : value;
    if (typeof content !== 'string') this.refuse(`${what} without text`);
    return typeof content === 'string' ? content : '';
  }

  private array(value: any, what: string): any[] {
    if (value !== undefined && !Array.isArray(value)) this.refuse(`${what} that is not a list`);
    return Array.isArray(value) ? value : [];
  }

  private list(nodes: any): any[] {
    const list = this.array(nodes, 'value');
    this.checkDuplicates(list);
    return list.map((node) => this.node(node));
  }

  /** Codama 2 forbids `getURL` next to `get_url`: both are `getUrl` in Kotlin, and one would replace the other. */
  private checkDuplicates(nodes: readonly any[]): void {
    const seen = new Map<string, string>();
    for (const node of nodes) {
      // A link is not a declaration: a tuple may hold the same type twice.
      if (typeof node?.identifier !== 'string' || node.kind === 'definedTypeLinkNode') continue;
      const name = camelCase(node.identifier);
      if (seen.has(name)) {
        const place = this.place.slice(1).join('.');
        this.refuse(`two ${node.kind} named ${name} (${seen.get(name)}, ${node.identifier})${place && ` in ${place}`}`);
      }
      seen.set(name, node.identifier);
    }
  }

  /** The integer in front of a value. It has no `transforms` of its own in the generated code. */
  private integer(node: any, where: string): any {
    const integer = this.node(node);
    if (node?.kind !== 'integerTypeNode' || integer.kind !== 'numberTypeNode') this.refuse(`${where} that is not a plain integer`);
    return integer;
  }

  /** The same node in the shape of Codama 1.x. */
  node(node: any): any {
    if (!isObject(node) || typeof node.kind !== 'string') {
      this.refuse(`${JSON.stringify(node) ?? 'nothing'} where a node is expected`);
      return { kind: 'refused' };
    }
    if (OPAQUE.has(node.kind)) return { kind: node.kind };
    if (!Object.hasOwn(NODES, node.kind)) {
      this.refuse(node.kind);
      return { kind: node.kind };
    }
    this.check(node);
    if (typeof node.identifier !== 'string') return this.transformed(node, this.translate(node));
    this.place.push(node.identifier);
    const translated = this.transformed(node, this.translate(node));
    this.place.pop();
    return translated;
  }

  /** Codama 1.x wraps a type where 2.0 lists its transforms, the innermost first. */
  private transformed(node: any, translated: any): any {
    let type = translated;
    for (const transform of this.array(node.transforms, 'transforms')) {
      if (transform?.kind === 'fixedSizeTransformNode') {
        this.check(transform);
        this.whole(transform.size, 'fixed size');
        type = { kind: 'fixedSizeTypeNode', idlKind: transform.kind, size: transform.size, type };
      } else if (transform?.kind === 'sizePrefixTransformNode') {
        this.check(transform);
        type = { kind: 'sizePrefixTypeNode', idlKind: transform.kind, type, prefix: this.integer(transform.prefix, 'size prefix') };
      } else {
        this.refuse(`${transform?.kind} (${node.kind})`);
      }
    }
    return type;
  }

  private translate(node: any): any {
    const { kind } = node;
    const named = (): any => ({ kind, name: this.name(node.identifier, kind), ...this.docs(node) });
    const optional = (key: string): any => (node[key] === undefined ? {} : { [key]: this.node(node[key]) });

    switch (kind) {
      case 'rootNode':
        return {
          kind,
          standard: node.standard,
          version: node.version,
          program: this.node(node.program),
          // Only their PDAs are generated: the rest is left out, so what it holds does not matter.
          additionalPrograms: this.list(
            this.array(node.additionalPrograms, 'additionalPrograms').map((program) =>
              isObject(program) ? { ...program, accounts: undefined, instructions: undefined, definedTypes: undefined, errors: undefined } : program,
            ),
          ),
        };
      case 'programNode':
        this.program = this.name(node.identifier, kind);
        this.types = new Map(
          this.array(node.definedTypes, 'definedTypes')
            .filter((type) => typeof type?.identifier === 'string')
            .map((type) => [camelCase(type.identifier), type.type]),
        );
        return {
          ...named(),
          publicKey: this.text(node.publicKey, 'program address'),
          version: node.version,
          accounts: this.list(node.accounts),
          instructions: this.list(node.instructions),
          definedTypes: this.list(node.definedTypes),
          pdas: this.list(node.pdas),
          errors: this.list(node.errors),
        };
      case 'accountNode':
        return { ...named(), ...(node.size === undefined ? {} : { size: node.size }), data: this.data(node.data) };
      case 'definedTypeNode':
        // Its class would be the struct or the enum alone, so its bytes would not be those of the type.
        if (CLASSES.includes(node.type?.kind) && node.type.transforms?.length) {
          this.refuse(`transforms on the shared type ${node.identifier} (${node.type.kind}): put them on the links to it, the bytes are the same`);
        }
        return { ...named(), type: this.node(node.type) };
      case 'variablePdaSeedNode':
        return { ...named(), type: this.node(node.type) };
      case 'errorNode':
        return { ...named(), code: node.code ?? this.refuse('error without code'), message: this.text(node.message, 'error message') };
      case 'pdaNode':
        return { ...named(), ...(node.programId === undefined ? {} : { programId: this.text(node.programId, 'program address') }), seeds: this.list(node.seeds) };
      case 'constantPdaSeedNode':
        return { kind, type: this.node(node.type), value: this.node(node.value) };
      case 'instructionNode':
        return this.instruction(node, named());
      case 'instructionAccountNode':
        for (const key of ['isWritable', 'isSigner']) if (node[key] === undefined) this.refuse(`account without ${key}`);
        return {
          ...named(),
          isWritable: node.isWritable,
          isSigner: node.isSigner,
          isOptional: node.isOptional ?? false,
          // Custom code finds this account: nothing else may stand for it.
          ...(hasPlugin(node, 'codama.resolver') ? { defaultValue: { kind: 'resolverValueNode' } } : optional('defaultValue')),
        };
      case 'instructionRemainingAccountsNode': {
        const { name, docs } = named();
        return {
          kind,
          // Accounts found by custom code: the caller must give them, an empty list by default would hide that.
          isOptional: node.isOptional === true && !hasPlugin(node, 'codama.resolver'),
          isSigner: node.isSigner ?? false,
          isWritable: node.isWritable ?? false,
          ...(docs ? { docs } : {}),
          value: { kind: 'argumentValueNode', name },
        };
      }

      case 'integerTypeNode':
      case 'floatTypeNode':
        return { kind: 'numberTypeNode', idlKind: kind, format: node.format, endian: node.endian ?? 'le' };
      // These only say how to read a number: the bytes are the number's.
      case 'fixedPointTypeNode':
      case 'dateTimeTypeNode':
      case 'durationTypeNode':
        return this.node(node.number);
      case 'booleanTypeNode':
        return { kind, size: this.integer(node.size, 'boolean') };
      case 'stringTypeNode':
        if (node.encoding !== 'utf8') this.refuse(`string encoding ${JSON.stringify(node.encoding)}`);
        return { kind };
      case 'arrayTypeNode':
        return { kind, item: this.node(node.item), count: this.node(node.count) };
      case 'optionTypeNode':
        return { kind, fixed: node.fixed ?? false, item: this.node(node.item), prefix: this.integer(node.prefix, 'option prefix') };
      case 'structTypeNode':
        return { kind, fields: this.list(node.fields) };
      case 'structFieldTypeNode':
        return {
          ...named(),
          ...(node.defaultValueStrategy ? { defaultValueStrategy: node.defaultValueStrategy } : {}),
          type: this.node(node.type),
          // Custom code finds this value, not the IDL: the caller has to give it.
          ...(hasPlugin(node, 'codama.resolver') ? {} : optional('defaultValue')),
        };
      case 'tupleTypeNode':
        return { kind, items: this.list(node.items) };
      case 'enumTypeNode':
        return { kind, variants: this.list(node.variants), size: this.integer(node.size, 'enum') };
      case 'enumVariantTypeNode':
        return this.variant(node, named());
      case 'definedTypeLinkNode':
      case 'pdaLinkNode': {
        // A link may name the program it is in.
        const own = isObject(node.program) && node.program.identifier !== undefined && this.name(node.program.identifier, kind) === this.program;
        return { ...named(), ...(own ? {} : optional('program')) };
      }

      case 'fixedCountNode':
        this.whole(node.value, 'fixed count');
        return { kind, value: node.value };
      case 'prefixedCountNode':
        return { kind, prefix: this.integer(node.prefix, 'count prefix') };

      // Numbers are strings in 2.0, so that big ones stay exact. They are copied in the code: only digits may pass.
      case 'integerValueNode':
      case 'floatValueNode': {
        const format = kind === 'integerValueNode' ? INTEGER : DECIMAL;
        if (typeof node.value !== 'string' || !format.test(node.value)) this.refuse(`number ${JSON.stringify(node.value)} (${kind})`);
        return { kind: 'numberValueNode', idlKind: kind, number: node.value };
      }
      case 'booleanValueNode':
        return { kind, boolean: node.boolean };
      case 'stringValueNode':
        return { kind, string: this.text(node.string, kind) };
      case 'bytesValueNode':
        return { kind, data: this.text(node.data, kind), encoding: node.encoding };
      case 'publicKeyValueNode':
        return { kind, publicKey: this.text(node.publicKey, 'address') };
      case 'enumValueNode':
        return { kind, enum: this.node(node.enum), variant: this.name(node.variant, kind), ...optional('value') };
      case 'injectedValueNode':
        return this.injected(node);
      case 'dataValueNode':
        // A path into nested data (`config.fees[0]`) has no Kotlin yet: an account computed from it is then required.
        return typeof node.path === 'string' && IDENTIFIER.test(node.path)
          ? { kind: 'argumentValueNode', idlKind: kind, name: camelCase(node.path) }
          : { kind };
      case 'pdaValueNode':
        return { kind, pda: this.node(node.pda), seeds: this.list(node.seeds), ...optional('programId') };
      case 'pdaSeedValueNode':
        return { ...named(), value: this.node(node.value) };
      case 'accountValueNode':
      case 'programLinkNode':
        return named();
      default:
        return { kind };
    }
  }

  private docs(node: any): { docs?: string[] } {
    if (node.docs === undefined) return {};
    const text = this.text(node.docs, 'docs');
    return { docs: text ? text.split('\n') : [] };
  }

  /**
   * The data of an instruction or of an account. A link to a shared type is replaced by that type: Kotlin needs its
   * fields. Only a plain link is followed, `transforms` on it change the bytes.
   */
  private data(node: any, open: readonly string[] = []): any {
    const data = this.node(node);
    if (data.kind !== 'definedTypeLinkNode' || data.program || open.includes(data.name) || !this.types.has(data.name)) return data;
    return this.data(this.types.get(data.name), [...open, data.name]);
  }

  private instruction(node: any, named: any): any {
    const provides = new Map<string, any>(this.array(node.provides, 'provides').map((p) => [p?.identifier, p?.node]));
    this.provided = provides;
    const data = node.data === undefined ? { kind: 'structTypeNode', fields: [] } : this.data(node.data);
    this.provided = null;
    if (data.kind !== 'structTypeNode') this.refuse(`instruction data ${idlKind(data)} (${named.name})`);
    return {
      ...named,
      optionalAccountStrategy: node.optionalAccountStrategy ?? 'programId',
      accounts: this.list(node.accounts),
      arguments: (data.fields ?? []).map((field: any) => ({ ...field, kind: 'instructionArgumentNode' })),
      ...(node.remainingAccounts ? { remainingAccounts: this.list(node.remainingAccounts) } : {}),
    };
  }

  private variant(node: any, named: any): any {
    const base = { ...named, ...(node.discriminator === undefined ? {} : { discriminator: node.discriminator }) };
    if (node.data === undefined) return { ...base, kind: 'enumEmptyVariantTypeNode' };
    const data = this.node(node.data);
    if (data.kind === 'structTypeNode') return { ...base, kind: 'enumStructVariantTypeNode', struct: data };
    const tuple = data.kind === 'tupleTypeNode' ? data : { kind: 'tupleTypeNode', items: [data] };
    return { ...base, kind: 'enumTupleVariantTypeNode', tuple };
  }

  /**
   * A default the instruction gives by its key. Outside the data of an instruction nobody knows yet who provides it,
   * not even that its fallback applies, so it stays unknown.
   */
  private injected(node: any): any {
    const unknown = { kind: 'injectedValueNode' };
    if (!this.provided) return unknown;
    const value = this.provided.has(node.key) ? this.provided.get(node.key) : node.fallback;
    if (value === undefined) return unknown;
    const provided = this.provided;
    // One step only: a provided value that is injected itself could go round in circles.
    this.provided = null;
    const translated = this.node(value);
    this.provided = provided;
    return translated;
  }
}

/**
 * Reads a Codama 2.x IDL and gives it back in the shape of Codama 1.x, the one the renderer works with. The input is not
 * changed. Throws with the list of everything that is not known, so that nothing is lost in silence.
 */
export function fromV2(root: unknown): RendererRoot {
  const translator = new Translator();
  const translated = translator.node(root);
  if (translator.problems.size) {
    throw new Error(`Unsupported Codama nodes:\n  ${[...translator.problems].join('\n  ')}`);
  }
  return translated;
}
