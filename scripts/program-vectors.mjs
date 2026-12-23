// For every instruction and account of the programs in idl/programs, builds a sample with the OFFICIAL JS client and
// writes a Kotlin test that builds the same one with the generated client. Samples per instruction:
//   full: every argument and optional account is given;
//   auto: the addresses that can be computed (PDAs) are left out, when the JS client can compute them too;
//   other: like auto, for a copy of the program at another address, which changes the computed addresses;
//   bare: options are null, and everything that has a default is left out, so defaults are compared too.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  AccountRole, createNoopSigner, getAddressDecoder, getAddressEncoder, getArrayEncoder, getBooleanEncoder,
  getShortU16Encoder, getTupleEncoder,
} from '@solana/kit';

// `skip` holds the samples where the published JS client is older than the IDL, so they cannot be equal.
const PROGRAMS = [
  { idl: 'system', js: '@solana-program/system' },
  { idl: 'stake', js: '@solana-program/stake' },
  { idl: 'address-lookup-table', js: '@solana-program/address-lookup-table' },
  { idl: 'compute-budget', js: '@solana-program/compute-budget' },
  { idl: 'memo', js: '@solana-program/memo' },
  {
    idl: 'loader-v3', js: '@solana-program/loader-v3',
    // The IDL was corrected on 2026-12-01, after @solana-program/loader-v3 0.8.0: a writable account in `close`
    // (solana-program/loader-v3#30) and optional accounts left out instead of replaced (#31).
    skip: ['setAuthority, bare', 'close', 'extendProgram'],
  },
  // The JS client for this program ships inside the token package, under other names.
  {
    idl: 'associated-token-account', js: '@solana-program/token',
    names: { create: 'CreateAssociatedToken', createIdempotent: 'CreateAssociatedTokenIdempotent' },
    accounts: { funder: 'payer', associatedTokenAccount: 'ata', wallet: 'owner' },
    // One token program in the JS client, two in the IDL; `createWithArgs` is not in the JS client.
    skip: ['recoverNested', 'createWithArgs'],
  },
  // No official JS client: compared with Solana Kit's own encoders, see configVectors().
  { idl: 'config' },
];

const outDir = process.argv[2];
const pascal = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const screaming = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const address = (i) => getAddressDecoder().decode(new Uint8Array(32).fill(i));
const pubkey = (a) => `SolanaPublicKey.from("${a}")`;

/** Top bit set and every byte different, so a sign, width or byte-order mistake shows. */
const NUMBERS = {
  u8: [0xf1, '0xF1u'], u16: [0xf1e2, '0xF1E2u'], u32: [0xf1e2d3c4, '0xF1E2D3C4u'], u64: [0xf1e2d3c4b5a69788n, '0xF1E2D3C4B5A69788uL'],
  i64: [-81985529216486896n, '-81985529216486896L'],
};

class Sampler {
  constructor(types) { this.types = types; this.next = 1; }

  /** The same value twice: for the JS client, and as Kotlin source. */
  sample(type, bare) {
    for (const t of type.transforms ?? []) if (t.kind !== 'sizePrefixTransformNode') throw new Error(`no sample for ${t.kind}`);
    switch (type.kind) {
      case 'integerTypeNode': {
        const n = NUMBERS[type.format];
        if (!n) throw new Error(`no sample for ${type.format}`);
        return { js: n[0], kt: n[1] };
      }
      case 'dateTimeTypeNode': return this.sample(type.number, bare);
      case 'booleanTypeNode': return { js: true, kt: 'true' };
      case 'publicKeyTypeNode': { const a = address(this.next++); return { js: a, kt: pubkey(a) }; }
      case 'stringTypeNode': return { js: 'héllo $x', kt: '"héllo \\$x"' };
      case 'bytesTypeNode': return { js: new Uint8Array([1, 2, 255]), kt: 'byteArrayOf(1, 2, -1)' };
      case 'optionTypeNode': return bare ? { js: null, kt: 'null' } : this.sample(type.item, bare);
      case 'arrayTypeNode': {
        const size = type.count.kind === 'fixedCountNode' ? type.count.value : 2;
        const items = Array.from({ length: size }, () => this.sample(type.item, bare));
        return { js: items.map((i) => i.js), kt: `listOf(${items.map((i) => i.kt).join(', ')})` };
      }
      case 'structTypeNode': return this.fields(type.fields ?? [], bare);
      case 'definedTypeLinkNode': return this.linked(type.identifier, bare);
      default: throw new Error(`no sample for ${type.kind}`);
    }
  }

  fields(fields, bare) {
    const values = fields.filter((f) => f.defaultValueStrategy !== 'omitted').map((f) => [f.identifier, this.sample(f.type, bare)]);
    return {
      js: Object.fromEntries(values.map(([name, v]) => [name, v.js])),
      kt: values.map(([name, v]) => `${name} = ${v.kt}`).join(', '),
    };
  }

  linked(name, bare) {
    const type = this.types.get(name);
    if (type.kind === 'structTypeNode') {
      const value = this.fields(type.fields ?? [], bare);
      return { js: value.js, kt: `${pascal(name)}(${value.kt})` };
    }
    if (type.kind !== 'enumTypeNode') return this.sample(type, bare);
    if (type.variants.every((v) => !v.data)) {
      const i = bare ? 0 : type.variants.length - 1;
      return { js: i, kt: `${pascal(name)}.${screaming(type.variants[i].identifier)}` };
    }
    return this.variant(name, type.variants[bare ? 0 : type.variants.length - 1], bare);
  }

  variant(name, v, bare) {
    const kt = `${pascal(name)}.${pascal(v.identifier)}`;
    const __kind = pascal(v.identifier);
    if (!v.data) return { js: { __kind }, kt };
    if (v.data.kind === 'structTypeNode') {
      const value = this.fields(v.data.fields, bare);
      return { js: { __kind, ...value.js }, kt: `${kt}(${value.kt})` };
    }
    if (v.data.kind !== 'tupleTypeNode') throw new Error(`no sample for a variant with ${v.data.kind}`);
    const items = v.data.items.map((t) => this.sample(t, bare));
    return { js: { __kind, fields: items.map((i) => i.js) }, kt: `${kt}(${items.map((i) => i.kt).join(', ')})` };
  }
}

const isSigner = (a) => a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER;
const isWritable = (a) => a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER;
const metas = (accounts) => accounts.map((a) => `${a.address}${isSigner(a) ? ' signer' : ''}${isWritable(a) ? ' writable' : ''}`);

async function instructionCase(ix, types, build, mode, accountsInJs = {}) {
  const bare = mode === 'bare';
  const auto = mode === 'auto' || mode === 'other';
  const programId = mode === 'other' ? address(99) : null;
  const sampler = new Sampler(types);
  const input = {};
  const kt = [];
  const bumps = [];
  const accountNames = new Set((ix.accounts ?? []).map((a) => a.identifier));
  // Defaults only the app knows are required in Kotlin, and the JS client has them in its async builder.
  const known = (d) => d && ['publicKeyValueNode', 'integerValueNode', 'noneValueNode', 'booleanValueNode'].includes(d.kind);
  for (const a of ix.accounts ?? []) {
    if (bare && (a.isOptional || known(a.defaultValue))) {
      // Kotlin wants to be told that an account is left out when the IDL gives it a default.
      if (a.isOptional && a.defaultValue && !known(a.defaultValue)) kt.push(`${a.identifier} = null`);
      continue;
    }
    if (auto && a.defaultValue?.kind === 'pdaValueNode') continue;
    const key = address(100 + sampler.next++);
    input[accountsInJs[a.identifier] ?? a.identifier] = a.isSigner ? createNoopSigner(key) : key;
    kt.push(`${a.identifier} = ${pubkey(key)}`);
  }
  for (const arg of ix.data?.fields ?? []) {
    const injected = arg.defaultValue?.kind === 'injectedValueNode';
    const defaultValue = injected ? ix.provides?.find((p) => p.identifier === arg.defaultValue.key)?.node : arg.defaultValue;
    if (arg.defaultValueStrategy === 'omitted' || (bare && known(defaultValue))) continue;
    const name = accountNames.has(arg.identifier) ? `${arg.identifier}Arg` : arg.identifier;
    if (auto && defaultValue?.kind === 'accountBumpValueNode') { bumps.push(name); continue; }
    const value = sampler.sample(arg.type, bare);
    input[name] = value.js;
    kt.push(`${name} = ${value.kt}`);
  }
  const built = await (programId ? build(input, { programAddress: programId }) : build(input));
  if (programId) kt.push(`programId = ${pubkey(programId)}`);
  // The JS client finds the bump by itself, Kotlin asks for it: here it is the last byte of the data.
  for (const name of bumps) kt.push(`${name} = ${built.data.at(-1)}u`);
  const call = `${ix.identifier}Instruction${auto ? 'Async' : ''}(${kt.join(', ')})`;
  return { id: `${ix.identifier}, ${mode}`, data: hex(built.data), metas: metas(built.accounts ?? []), kt: auto ? `runBlocking { ${call} }` : call };
}

function configVectors() {
  const [a, b, account] = [address(1), address(2), address(3)];
  const keys = getArrayEncoder(getTupleEncoder([getAddressEncoder(), getBooleanEncoder()]), { size: getShortU16Encoder() });
  const many = Array.from({ length: 200 }, (_, i) => [address(i), i % 2 === 0]);
  const item = ([key, signs]) => `KeysItemOf(${pubkey(key)}, ${signs})`;
  const one = (id, list, kt) => ({
    id, data: hex([...keys.encode(list), 7, 8]), metas: [`${account} signer writable`, `${a} signer`],
    kt: `storeInstruction(configAccount = ${pubkey(account)}, configAccountIsSigner = true, keys = ${kt}, data = byteArrayOf(7, 8), signers = listOf(${pubkey(a)}))`,
  });
  return [
    one('store, two keys', [[a, true], [b, false]], `listOf(${[[a, true], [b, false]].map(item).join(', ')})`),
    // 200 items need a two-byte length.
    one('store, 200 keys', many, 'List(200) { i -> KeysItemOf(SolanaPublicKey(ByteArray(32) { i.toByte() }), i % 2 == 0) }'),
  ].map((c) => ({ ...c, kt: c.kt.replaceAll('KeysItemOf', 'ConfigKeysItem') }));
}

const report = [];
mkdirSync(outDir, { recursive: true });
for (const { idl, js, names, accounts: accountsInJs, skip = [] } of PROGRAMS) {
  const { program } = JSON.parse(readFileSync(new URL(`../idl/programs/${idl}.json`, import.meta.url), 'utf8'));
  const types = new Map((program.definedTypes ?? []).map((t) => [t.identifier, t.type]));
  const pkg = `codama.generated.programs.${idl.replaceAll('-', '')}`;
  const client = js ? await import(js) : null;
  const instructions = client ? [] : configVectors();
  const accounts = [];
  const missing = [];
  if (client) {
    for (const ix of program.instructions) {
      const build = client[`get${names?.[ix.identifier] ?? pascal(ix.identifier)}Instruction`];
      if (skip.includes(ix.identifier)) { missing.push(ix.identifier); continue; }
      for (const mode of ['full', 'bare']) {
        if (skip.includes(`${ix.identifier}, ${mode}`)) missing.push(`${ix.identifier}, ${mode}`);
        else instructions.push(await instructionCase(ix, types, build, mode, accountsInJs));
      }
      const buildAsync = client[`get${names?.[ix.identifier] ?? pascal(ix.identifier)}InstructionAsync`];
      if (buildAsync && ix.accounts.some((a) => a.defaultValue?.kind === 'pdaValueNode')) {
        for (const mode of ['auto', 'other']) instructions.push(await instructionCase(ix, types, buildAsync, mode));
      }
    }
    for (const a of program.accounts ?? []) {
      const encoder = client[`get${pascal(a.identifier)}Encoder`]();
      const only = a.data.fields?.length === 1 && types.get(a.data.fields[0].type.identifier);
      // An account that is one enum with data: check every variant.
      const samples = only?.kind === 'enumTypeNode'
        ? only.variants.map((v) => {
          const value = new Sampler(types).variant(a.data.fields[0].type.identifier, v, false);
          return { id: `${a.identifier}, ${v.identifier}`, js: { [a.data.fields[0].identifier]: value.js }, kt: `${a.data.fields[0].identifier} = ${value.kt}` };
        })
        : [false, true].map((bare) => ({ id: `${a.identifier}, ${bare ? 'bare' : 'full'}`, ...new Sampler(types).fields(a.data.fields, bare) }));
      for (const s of samples) accounts.push({ id: s.id, data: hex(encoder.encode(s.js)), type: pascal(a.identifier), kt: `${pascal(a.identifier)}(${s.kt})` });
    }
  }
  report.push(`${idl}: ${new Set(instructions.map((c) => c.id.split(',')[0])).size}/${program.instructions.length} instructions, ${accounts.length} account samples${missing.length ? `, not compared: ${missing.join('; ')}` : ''}`);

  // Programs whose data does not start with a constant (Memo, Config) have no parser.
  const hasParser = program.instructions.some((ix) => ix.data?.fields?.[0]?.defaultValueStrategy === 'omitted');
  const lines = [
    ...instructions.map((c) => `        instruction("${c.id}", "${c.data}", listOf(${c.metas.map((m) => `"${m}"`).join(', ')}), ${c.kt})${hasParser ? ` { parse${pascal(program.identifier)}Instruction(it, it.programId)?.toInstruction(it.programId) }` : ''}`),
    ...accounts.map((c) => `        account("${c.id}", "${c.data}", ${c.kt}.encode()) { ${c.type}.decode(it).encode() }`),
  ];
  const name = `${idl.split('-').map(pascal).join('')}MatchesJsTest`;
  const imports = [
    `${pkg}.instructions.*`,
    ...(accounts.length ? [`${pkg}.accounts.*`] : []),
    ...(types.size ? [`${pkg}.types.*`] : []),
    'com.solana.publickey.SolanaPublicKey',
    ...(instructions.some((c) => c.kt.startsWith('runBlocking')) ? ['kotlinx.coroutines.runBlocking'] : []),
    'kotlin.test.Test',
  ];
  writeFileSync(`${outDir}/${name}.kt`, `// Generated by scripts/program-vectors.mjs with ${js ?? 'the encoders of @solana/kit'}. Do not edit.
package codama.generated.programs

${imports.map((i) => `import ${i}`).join('\n')}

class ${name} {
    @Test
    fun sameBytesAndAccounts() = SameAsJs.check {
${lines.join('\n')}
    }
}
`);
}
console.log(report.join('\n'));
