// A made-up program that gathers the cases most likely to give wrong code: names that hide each other, small length
// prefixes, addresses computed with another program... Kotlin must compile it and agree with Solana Kit's encoders.
import { writeFileSync } from 'node:fs';
import { createFromRoot } from 'codama';
import {
  addEncoderSizePrefix, getAddressDecoder, getAddressEncoder, getArrayEncoder, getBase58Decoder, getProgramDerivedAddress,
  getStructEncoder, getU16Encoder, getU32Encoder, getU64Encoder, getU8Encoder, getUtf8Encoder, Endian,
} from '@solana/kit';
import { renderVisitor } from '../dist/index.js';

const outDir = 'kotlin-demo/src/test/kotlin';
const pkg = 'codama.generated.programs.edge';
const address = (i) => getAddressDecoder().decode(new Uint8Array(32).fill(i));
const [PROGRAM, OTHER, OWNER, CUSTOM] = [address(50), address(51), address(52), address(53)];
const hex = (b) => Buffer.from(b).toString('hex');
const key = (a) => `SolanaPublicKey.from("${a}")`;

const num = (format, endian = 'le') => ({ kind: format.startsWith('f') ? 'floatTypeNode' : 'integerTypeNode', format, endian });
const u8 = num('u8');
const publicKey = { kind: 'publicKeyTypeNode' };
const link = (identifier) => ({ kind: 'definedTypeLinkNode', identifier });
const field = (identifier, type, rest) => ({ kind: 'structFieldTypeNode', identifier, type, ...rest });
const struct = (...fields) => ({ kind: 'structTypeNode', fields });
const tuple = (...items) => ({ kind: 'tupleTypeNode', items });
const variant = (identifier, data) => ({ kind: 'enumVariantTypeNode', identifier, ...(data ? { data } : {}) });
const defined = (identifier, type) => ({ kind: 'definedTypeNode', identifier, type });
const list = (item, prefix) => ({ kind: 'arrayTypeNode', item, count: { kind: 'prefixedCountNode', prefix } });
const text = (prefix) => ({ kind: 'stringTypeNode', encoding: 'utf8', transforms: [{ kind: 'sizePrefixTransformNode', prefix }] });
const omitted = (defaultValue) => ({ defaultValue, defaultValueStrategy: 'omitted' });
const account = (identifier, rest) => ({ kind: 'instructionAccountNode', identifier, isWritable: false, isSigner: false, isOptional: false, ...rest });
const from = (kind, identifier) => ({ kind, identifier });
const pdaDefault = (identifier, seeds = [], rest) => ({
  defaultValue: { kind: 'pdaValueNode', pda: { kind: 'pdaLinkNode', identifier }, seeds: seeds.map(([seed, value]) => ({ kind: 'pdaSeedValueNode', identifier: seed, value })), ...rest },
});
const word = (s) => ({ kind: 'constantPdaSeedNode', type: { kind: 'bytesTypeNode' }, value: { kind: 'bytesValueNode', encoding: 'base58', data: getBase58Decoder().decode(new TextEncoder().encode(s)) } });
const seed = (identifier, type) => ({ kind: 'variablePdaSeedNode', identifier, type });
const tag = (n) => field('discriminator', u8, omitted({ kind: 'integerValueNode', value: `${n}` }));

const root = {
  kind: 'rootNode', standard: 'codama', version: '2.0.0',
  program: {
    kind: 'programNode', identifier: 'edge', publicKey: PROGRAM, version: '0.0.0',
    definedTypes: [
      defined('config', struct(field('fee', num('u16')))),
      defined('color', struct(field('r', u8), field('w', u8), field('v0', u8))),
      defined('mode', { kind: 'enumTypeNode', size: u8, variants: [variant('slow'), variant('fast')] }),
      defined('edgeInstruction', struct(field('x', u8))),
      defined('transfer_args', struct(tag(2), field('raw_amount', num('u64')), field('config', { ...link('config'), transforms: [{ kind: 'sizePrefixTransformNode', prefix: num('u32') }] }))),
      defined('value', { kind: 'enumTypeNode', size: num('u16', 'be'), variants: [
        variant('string', tuple(text(u8))),
        variant('list', tuple(list(publicKey, u8))),
        variant('nothing', struct()),
      ] }),
    ],
    accounts: [
      { kind: 'accountNode', identifier: 'config', data: struct(field('x', num('u64'))) },
      { kind: 'accountNode', identifier: 'pool', data: struct(
        field('mode', link('mode'), omitted({ kind: 'enumValueNode', enum: link('mode'), variant: 'fast' })),
        field('config', link('config')),
        field('rate', num('f64'), {}),
      ) },
      { kind: 'accountNode', identifier: 'receipt', data: link('transfer_args') },
    ],
    pdas: [
      { kind: 'pdaNode', identifier: 'vault', seeds: [word('vault'), seed('owner', publicKey)] },
      { kind: 'pdaNode', identifier: 'numbered', seeds: [seed('index', num('u32'))] },
      { kind: 'pdaNode', identifier: 'fixed', programId: OTHER, seeds: [word('fixed')] },
    ],
    instructions: [
      { kind: 'instructionNode', identifier: 'list',
        accounts: [
          account('owner', { isSigner: true }),
          account('maybe', { isOptional: true }),
          account('vault', pdaDefault('vault', [['owner', from('accountValueNode', 'owner')]])),
          account('receiver', { defaultValue: from('accountValueNode', 'vault') }),
          account('numbered', pdaDefault('numbered', [['index', { kind: 'integerValueNode', value: '7' }]])),
          account('fixed', pdaDefault('fixed')),
          account('elsewhere', pdaDefault('vault', [['owner', from('accountValueNode', 'owner')]], { programId: from('accountValueNode', 'receiver') })),
          account('unknown', pdaDefault('vault', [['owner', from('accountValueNode', 'maybe')]])),
        ],
        data: struct(tag(1), field('w', u8), field('r', u8), field('v0', text(u8)), field('config', link('config')), field('input', link('edgeInstruction')), field('scale', num('f64'), { defaultValue: { kind: 'floatValueNode', value: '1' } })),
      },
      { kind: 'instructionNode', identifier: 'transfer', accounts: [account('owner', { isSigner: true })], data: link('transfer_args') },
    ],
  },
  additionalPrograms: [{ kind: 'programNode', identifier: 'other', publicKey: OTHER, version: '0.0.0', pdas: [{ kind: 'pdaNode', identifier: 'vault', seeds: [word('vault'), seed('owner', publicKey)] }] }],
};

const { packageName, runtimePackage } = { packageName: pkg, runtimePackage: 'codama.generated.programs.runtime' };
createFromRoot(root).accept(renderVisitor(outDir, { packageName, runtimePackage, emitRuntime: false }));

const utf8 = (s) => getUtf8Encoder().encode(s);
const pda = async (programAddress, ...seeds) => (await getProgramDerivedAddress({ programAddress, seeds }))[0];
const owner = getAddressEncoder().encode(OWNER);
const RECEIVER = address(54);
const shortText = addEncoderSizePrefix(getUtf8Encoder(), getU8Encoder());
const f64 = (n) => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b; };
const be16 = (n) => getU16Encoder({ endian: Endian.Big }).encode(n);
const joined = (...parts) => hex(Buffer.concat(parts.map((p) => Buffer.from(p))));

const metas = async (programId) => [
  `${OWNER} signer`, `${programId}`, await pda(programId, utf8('vault'), owner), RECEIVER,
  await pda(programId, getU32Encoder().encode(7)), await pda(OTHER, utf8('fixed')), await pda(RECEIVER, utf8('vault'), owner), address(55),
];
const data = joined([1], [5], [6], shortText.encode('hé'), getU16Encoder().encode(300), [9], f64(1));
const call = (rest) => `runBlocking { listInstructionAsync(owner = ${key(OWNER)}, receiver = ${key(RECEIVER)}, unknown = ${key(address(55))}, w_ = 5u, r_ = 6u, v0_ = "hé", config = Config(300u), input = ${pkg}.types.EdgeInstruction(9u)${rest}) }`;
const quoted = (list) => `listOf(${list.map((s) => `"${s}"`).join(', ')})`;
const parse = '{ parseEdgeInstruction(it, it.programId)?.toInstruction(it.programId) }';
const sharedData = joined([2], getU64Encoder().encode(7), getU32Encoder().encode(2), getU16Encoder().encode(300));
const keys = getArrayEncoder(getAddressEncoder(), { size: getU8Encoder() });

const lines = [
  `instruction("computed addresses", "${data}", ${quoted(await metas(PROGRAM))}, ${call('')}) ${parse}`,
  `instruction("computed addresses, other program", "${data}", ${quoted(await metas(CUSTOM))}, ${call(`, programId = ${key(CUSTOM)}`)}) ${parse}`,
  `instruction("data that is a shared type", "${sharedData}", listOf("${OWNER} signer"), transferInstruction(owner = ${key(OWNER)}, rawAmount = 7uL, config = Config(300u))) ${parse}`,
  `account("account that is a shared type", "${sharedData}", Receipt(7uL, codama.generated.programs.edge.types.Config(300u)).encode()) { Receipt.decode(it).encode() }`,
  `account("account whose field type has the name of an account", "${joined([1], getStructEncoder([['fee', getU16Encoder()]]).encode({ fee: 5 }), f64(2.5))}", Pool(codama.generated.programs.edge.types.Config(5u), 2.5).encode()) { Pool.decode(it).encode() }`,
  `account("the account with that name", "${hex(getU64Encoder().encode(5))}", codama.generated.programs.edge.accounts.Config(5uL).encode()) { codama.generated.programs.edge.accounts.Config.decode(it).encode() }`,
  `account("fields named like local variables", "010203", Color(1u, 2u, 3u).encode()) { Color.decode(it).encode() }`,
  `account("variant named String", "${joined(be16(0), shortText.encode('hé'))}", Value.String("hé").encode()) { Value.decode(it).encode() }`,
  `account("variant named List", "${joined(be16(1), keys.encode([OWNER, OTHER]))}", Value.List(listOf(${key(OWNER)}, ${key(OTHER)})).encode()) { Value.decode(it).encode() }`,
  `account("variant without fields", "0002", Value.Nothing.encode()) { Value.decode(it).encode() }`,
  `account("longest text", "${joined(be16(0), shortText.encode('a'.repeat(255)))}", Value.String("a".repeat(255)).encode()) { Value.decode(it).encode() }`,
  `same("PDA of the additional program", "${await pda(OTHER, utf8('vault'), owner)}", runBlocking { findOtherVaultPda(${key(OWNER)}).base58() })`,
  'refused("text too long for its prefix") { Value.String("a".repeat(256)).encode() }',
  `refused("list too long for its prefix") { Value.List(List(256) { ${key(OWNER)} }).encode() }`,
];
writeFileSync(`${outDir}/codama/generated/programs/EdgeCasesTest.kt`, `// Generated by scripts/edge-cases.mjs with the encoders of @solana/kit. Do not edit.
package codama.generated.programs

import ${pkg}.accounts.Pool
import ${pkg}.accounts.Receipt
import ${pkg}.instructions.*
import ${pkg}.pdas.findOtherVaultPda
import ${pkg}.types.*
import com.solana.publickey.SolanaPublicKey
import kotlinx.coroutines.runBlocking
import kotlin.test.Test

class EdgeCasesTest {
    @Test
    fun sameBytesAndAccounts() = SameAsJs.check {
${lines.map((l) => `        ${l}`).join('\n')}
    }
}
`);
console.log('edge cases: 2 instructions, 6 types, 3 accounts, 4 PDAs');
