import { rootNodeFromAnchor, type AnchorIdl } from '@codama/nodes-from-anchor';
import type { RootNode } from 'codama';

type Json = Record<string, any>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const quote = (value: unknown): string => JSON.stringify(value) ?? 'nothing';

/**
 * Reads the text of an IDL file, for the command and for scripts: a Codama IDL is given back as it is, an Anchor one is converted with the official converter.
 * The renderer then checks the version of Codama and everything the IDL contains.
 */
export function readIdl(json: string): RootNode {
  let idl: unknown;
  try {
    idl = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`The IDL is not valid JSON in UTF-8: ${(err as Error).message}`);
  }
  if (isObject(idl) && idl.kind === 'rootNode') return idl as unknown as RootNode;
  if (!isObject(idl) || 'kind' in idl || !Array.isArray(idl.instructions)) {
    throw new Error('Expected a Codama 2 IDL (a rootNode) or an Anchor IDL');
  }
  const recent = checkFormat(idl);
  try {
    checkTypes(idl);
    leaveOutRepeatedSeeds(idl);
    const root = rootNodeFromAnchor((recent ? resolveGenerics(idl) : idl) as AnchorIdl);
    return leaveOutNumberSeeds(recent ? leaveOutGuesses(root, idl) : root);
  } catch (err) {
    throw new Error(`Cannot convert this Anchor IDL: ${(err as Error).message}`);
  }
}

/** The accounts of an instruction, without their groups, in the order of the transaction. */
const flatAccounts = (accounts: unknown): Json[] =>
  list(accounts).flatMap((account) => (isObject(account) && 'accounts' in account ? flatAccounts(account.accounts) : [account]));

/**
 * Whether the IDL comes from Anchor 0.30 or later. The converter reads everything that is not marked "spec 0.1.0" as an older
 * one. It would then lose the signers, the writable accounts and the discriminators of a newer one without a word, so the
 * format has to be certain.
 */
function checkFormat(idl: Json): boolean {
  const metadata = isObject(idl.metadata) ? idl.metadata : {};
  const recent = metadata.spec === '0.1.0';
  const wrongFlags = recent ? ['isMut', 'isSigner', 'isOptional'] : ['writable', 'signer'];
  for (const ix of idl.instructions) {
    if (!isObject(ix) || !Array.isArray(ix.args) || !Array.isArray(ix.accounts)) {
      throw new Error('This Anchor IDL has an instruction without "args" or "accounts"');
    }
    const flag = wrongFlags.find((key) => flatAccounts(ix.accounts).some((account) => isObject(account) && key in account));
    if (flag && (recent || metadata.spec === undefined)) {
      throw new Error(
        `The instruction ${quote(ix.name)} has an account with ${quote(flag)}, ` +
          (recent ? 'which "spec 0.1.0" does not have' : 'as in Anchor 0.30 or later, but "metadata.spec" is missing'),
      );
    }
  }

  if (recent) {
    if (typeof metadata.name !== 'string' || !idl.address) {
      throw new Error('This Anchor IDL needs "metadata.name" and "address" (the address of the program)');
    }
    const items = [...idl.instructions, ...list(idl.accounts), ...list(idl.events)];
    const bare = items.find((item) => !Array.isArray(item?.discriminator));
    if (bare) throw new Error(`${quote(bare.name)} has no "discriminator" in this Anchor IDL`);
    return true;
  }
  if (metadata.spec !== undefined) {
    throw new Error(`codama-kotlin reads Anchor IDLs of spec 0.1.0, not ${quote(metadata.spec)}`);
  }
  if ('address' in idl || idl.instructions.some((ix: Json) => 'discriminator' in ix)) {
    throw new Error(
      'This looks like an IDL of Anchor 0.30 or later, but "metadata.spec" is missing. Make it again with "anchor build", ' +
        'or add "spec": "0.1.0" to "metadata" if you know that it has this format',
    );
  }
  if (metadata.origin !== undefined && metadata.origin !== 'anchor') {
    throw new Error(`Expected an IDL made by Anchor, not by ${quote(metadata.origin)}`);
  }
  if (typeof idl.name !== 'string' || typeof idl.version !== 'string') {
    throw new Error('Expected a Codama 2 IDL (a rootNode) or an Anchor IDL. An older Anchor IDL has a "name" and a "version"');
  }
  if (!metadata.address) {
    throw new Error(
      'This Anchor IDL does not say the address of the program. Add it to the file: "metadata": { "address": "<program id>" }',
    );
  }
  return false;
}

/** The names of the types that a type uses, in both formats. */
function usedTypes(type: unknown): string[] {
  if (Array.isArray(type)) return type.flatMap(usedTypes);
  if (!isObject(type)) return [];
  const { defined, ...rest } = type;
  const name = isObject(defined) ? defined.name : defined;
  return [...(typeof name === 'string' ? [name] : []), ...usedTypes(isObject(defined) ? defined.generics : []), ...usedTypes(Object.values(rest))];
}

function checkTypes(idl: Json): void {
  const types = new Map<string, Json>(list(idl.types).map((type) => [type.name, type]));
  types.forEach((type) => checkLayout(type, types));

  // The converter keeps accounts and events apart from the types, where the others look for them.
  const apart = new Set<string>([...list(idl.accounts), ...list(idl.events)].map((item) => item.name));
  const events = new Set<string>(list(idl.events).map((event) => event.name));
  const users = [
    ...idl.instructions.map((ix: Json) => ix.args),
    ...[...types.values()].filter((type) => !events.has(type.name)).map((type) => type.type),
    ...list(idl.accounts).map((account) => account.type),
  ];
  const used = usedTypes(users);
  const path = [...types.keys(), ...used].find((name) => String(name).includes('::'));
  if (path) throw new Error(`the type name ${quote(path)} has a path: rename it everywhere in the IDL, without "::"`);
  const shared = used.find((name) => apart.has(name));
  if (shared) throw new Error(`${quote(shared)} is an account or an event that is also used as a type, which is not supported`);
}

/** The converter reads every type as Borsh. That is also right for "bytemuck", which allows no padding. */
function checkLayout(type: Json, types: Map<string, Json>): void {
  const layout = type.serialization;
  if (layout === undefined || layout === 'borsh' || layout === 'bytemuck') return;
  if (layout !== 'bytemuckunsafe') {
    throw new Error(`the serialization of the type ${quote(type.name)} is ${quote(layout)}, which is not supported`);
  }
  const problem = paddingRisk(type, types);
  if (problem) throw new Error(`the zero-copy type ${quote(type.name)} is not supported: ${problem}`);
}

/** Why a type in memory may not have the bytes of Borsh, or undefined when it has them. */
function paddingRisk(type: Json, types: Map<string, Json>, inside: string[] = []): string | undefined {
  if (type.serialization === 'bytemuck') return undefined;
  if (inside.includes(type.name)) return `${quote(type.name)} contains itself`;
  const body = type.type;
  // The IDL does not tell repr(u8) from repr(u32).
  if (body?.kind === 'enum') return `the IDL does not show the size of the enum ${quote(type.name)}`;
  // Rust may move the fields of a packed type that is not repr(C), and does so.
  const exact = type.repr?.kind === 'transparent' || (type.repr?.kind === 'c' && type.repr.packed === true);
  if (body?.kind === 'struct' && !exact) {
    return `${quote(type.name)} is not packed as repr(C, packed), so it may have padding or another order that the IDL does not show`;
  }
  const visit = (part: any): string | undefined => {
    if (Array.isArray(part)) return part.map(visit).find(Boolean);
    if (part === 'string' || part === 'bytes') return `it has a field of type ${quote(part)}`;
    if (!isObject(part)) return undefined;
    if ('option' in part || 'coption' in part || 'vec' in part) return `it has an option or a list in ${quote(type.name)}`;
    if (isObject(part.defined)) {
      const target = types.get(part.defined.name);
      return (target && paddingRisk(target, types, [...inside, type.name])) ?? visit(list(part.defined.generics).map((arg) => arg.type));
    }
    return visit(part.type ?? part.array ?? part.alias ?? part.value ?? part.fields);
  };
  return visit(body);
}

/**
 * Codama names the seeds of an address, so it cannot hold the same one twice. Without its address, the account becomes a
 * parameter that the app gives.
 */
function leaveOutRepeatedSeeds(idl: Json): void {
  for (const account of idl.instructions.flatMap((ix: Json) => flatAccounts(ix.accounts))) {
    const names = list(account.pda?.seeds)
      .filter((seed) => typeof seed.path === 'string')
      .map((seed) => seed.path.replace(/[._]/g, '').toLowerCase());
    if (new Set(names).size !== names.length) delete account.pda;
  }
}

/**
 * Anchor does not write whether a program turns the numbers in its seeds into bytes with to_le_bytes or to_be_bytes, and both are
 * used. The address could be a wrong one: the account becomes a parameter that the app gives, unless the number is one byte.
 * The number may also be inside the type of the seed, or be a constant of an older IDL.
 */
function leaveOutNumberSeeds(root: RootNode): RootNode {
  const types = new Map<string, any>((root.program.definedTypes ?? []).map((type) => [type.identifier, type.type]));
  const hasNumber = (node: any, inside: string[] = []): boolean => {
    if (typeof node !== 'object' || node === null) return false;
    if (node.kind === 'floatTypeNode') return true;
    if (node.kind === 'integerTypeNode') return !['u8', 'i8'].includes(node.format);
    if (node.kind === 'definedTypeLinkNode') {
      const name = node.identifier;
      return !inside.includes(name) && hasNumber(types.get(name), [...inside, name]);
    }
    return Object.values(node).some((child) => hasNumber(child, inside));
  };
  const unsure = new Set<string>();
  const instructions = (root.program.instructions ?? []).map((ix) => {
    const accounts = (ix.accounts ?? []).map((account) => {
      const value = account.defaultValue;
      if (value?.kind !== 'pdaValueNode') return account;
      const link = value.pda;
      const pda: any = link.kind === 'pdaLinkNode' ? root.program.pdas?.find((p) => p.identifier === link.identifier) : link;
      if (!(pda?.seeds ?? []).some((seed: any) => hasNumber(seed.type))) return account;
      // The address of another program stays in the account: one of ours may have the same name.
      if (link.kind === 'pdaLinkNode') unsure.add(pda.identifier);
      const { defaultValue, ...rest } = account;
      return rest;
    });
    return ix.accounts ? { ...ix, accounts } : ix;
  });
  if (unsure.size === 0) return root;
  const pdas = (root.program.pdas ?? []).filter((pda) => !unsure.has(pda.identifier));
  return { ...root, program: { ...root.program, instructions, pdas } } as RootNode;
}

/**
 * Replaces each use of a generic type by its content. The converter does it too, but it mixes up the names when a generic type
 * uses another one, which would give wrong bytes.
 */
function resolveGenerics(idl: Json): Json {
  const generic = new Map<string, Json>(list(idl.types).filter((type) => type.generics).map((type) => [type.name, type]));

  const resolve = (node: any, args: Map<string, any>, inside: string[]): any => {
    if (Array.isArray(node)) return node.map((item) => resolve(item, args, inside));
    if (!isObject(node)) return node;
    if (typeof node.generic === 'string') {
      if (!args.has(node.generic)) throw new Error(`nothing gives the generic ${quote(node.generic)}`);
      return args.get(node.generic);
    }
    if (!isObject(node.defined)) {
      return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, resolve(value, args, inside)]));
    }
    const { name } = node.defined;
    const type = generic.get(name);
    if (!type) return { defined: { name } };
    if (inside.includes(name)) throw new Error(`the generic type ${quote(name)} contains itself`);
    const given = list(node.defined.generics);
    const own = new Map(
      type.generics.map((parameter: Json, i: number) => {
        if (!given[i]) throw new Error(`the generic type ${quote(name)} is used without its ${quote(parameter.name)}`);
        return [parameter.name, parameter.kind === 'const' ? constant(given[i].value ?? given[i].type?.generic, args) : resolve(given[i].type, args, inside)];
      }),
    );
    return resolve(type.type, own as Map<string, any>, [...inside, name]);
  };

  // A constant of the generic type around is given by its name.
  const constant = (value: unknown, args: Map<string, any>): number => {
    if (typeof value === 'string' && typeof args.get(value) === 'number') return args.get(value);
    if (!/^(\d+|0x[0-9a-fA-F]+)$/.test(String(value))) throw new Error(`the generic constant ${quote(value)} is not a plain number`);
    return Number(value);
  };

  const none = new Map<string, any>();
  return {
    ...idl,
    instructions: idl.instructions.map((ix: Json) => ({
      ...ix,
      args: resolve(ix.args, none, []),
      ...(ix.returns === undefined ? {} : { returns: resolve(ix.returns, none, []) }),
    })),
    ...(idl.constants ? { constants: list(idl.constants).map((item) => ({ ...item, type: resolve(item.type, none, []) })) } : {}),
    types: list(idl.types).filter((type) => !type.generics).map((type) => ({ ...type, type: resolve(type.type, none, []) })),
  };
}

/**
 * Codama gives known addresses to accounts with a known name, such as the SPL Token program to "token_program". Since version
 * 0.30, Anchor writes the address of an account that has only one: without it, the program also accepts others (Token-2022),
 * and the app has to choose.
 */
function leaveOutGuesses(root: RootNode, idl: Json): RootNode {
  const instructions = (root.program.instructions ?? []).map((ix, i) => {
    const source = flatAccounts(idl.instructions[i].accounts);
    const accounts = (ix.accounts ?? []).map((account, j) => {
      if (source[j].address || account.defaultValue?.kind !== 'publicKeyValueNode') return account;
      const { defaultValue, ...rest } = account;
      return rest;
    });
    return ix.accounts ? { ...ix, accounts } : ix;
  });
  return { ...root, program: { ...root.program, ...(root.program.instructions ? { instructions } : {}) } } as RootNode;
}
