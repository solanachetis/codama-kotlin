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

const pay = (value) => field('discriminator', { kind: 'bytesTypeNode', transforms: [{ kind: 'fixedSizeTransformNode', size: 2 }] }, omitted({ kind: 'bytesValueNode', encoding: 'base16', data: value }));
const sized = (type) => ({ ...type, transforms: [{ kind: 'sizePrefixTransformNode', prefix: u8 }] });
const option = (item) => ({ kind: 'optionTypeNode', item, prefix: u8 });
const bool = { kind: 'booleanTypeNode', size: u8 };
const vaultOf = (identifier, publicKey, rest) => ({
  kind: 'programNode', identifier, publicKey, version: '0.0.0', pdas: [{ kind: 'pdaNode', identifier: 'vault', seeds: [word('vault'), seed('owner', { kind: 'publicKeyTypeNode' })] }], ...rest,
});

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
      // Numbers that do not fit in an Int.
      defined('huge', { kind: 'enumTypeNode', size: num('u32'), variants: [variant('small', struct()), { ...variant('big', struct(field('x', u8))), discriminator: 4000000000 }] }),
      defined('step', { kind: 'enumTypeNode', size: num('u16', 'be'), variants: [variant('open'), variant('close')] }),
      defined('flags', struct(field('on', bool), field('maybe', option(bool)))),
    ],
    errors: [{ kind: 'errorNode', identifier: 'too_big', code: 3406457176, message: 'Too big' }],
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
          account('resolved_vault'),
        ],
        data: struct(tag(1), field('w', u8), field('r', u8), field('v0', text(u8)), field('config', link('config')), field('input', link('edgeInstruction')), field('scale', num('f64'), { defaultValue: { kind: 'floatValueNode', value: '1' } })),
      },
      { kind: 'instructionNode', identifier: 'transfer', accounts: [account('owner', { isSigner: true })], data: link('transfer_args') },
      { kind: 'instructionNode', identifier: 'choose',
        accounts: [
          account('owner'),
          account('payer', { isOptional: true, isSigner: true, isWritable: true, defaultValue: { kind: 'payerValueNode' } }),
          account('copy', { isOptional: true, defaultValue: from('accountValueNode', 'owner') }),
        ],
        data: struct(tag(3), field('program_id', publicKey), field('flags', sized(link('flags')))),
      },
      { kind: 'instructionNode', identifier: 'either', optionalAccountStrategy: 'omitted',
        accounts: [account('owner'), account('maybe', { isOptional: true, isSigner: 'either' })], data: struct(tag(4)) },
      // The same data may be any of these three, but only one of the last two.
      { kind: 'instructionNode', identifier: 'wide', data: struct(tag(5), field('rest', { kind: 'bytesTypeNode' })) },
      { kind: 'instructionNode', identifier: 'narrow', data: struct(tag(5), field('second', u8, omitted({ kind: 'integerValueNode', value: '2' })), field('x', u8)) },
      { kind: 'instructionNode', identifier: 'twin', data: struct(pay('0502'), field('x', u8)) },
      { kind: 'instructionNode', identifier: 'buy', data: struct(pay('0601'), field('x', u8)) },
      { kind: 'instructionNode', identifier: 'sell', data: struct(pay('0602'), field('x', u8)) },
      // Discriminators that are not numbers or bytes. The last two are the same two bytes.
      ...['open', 'close'].map((step) => ({ kind: 'instructionNode', identifier: step, data: struct(field('step', link('step'), omitted({ kind: 'enumValueNode', enum: link('step'), variant: step })), field('x', u8)) })),
      { kind: 'instructionNode', identifier: 'compact', data: struct(field('tag', num('shortU16'), omitted({ kind: 'integerValueNode', value: '300' })), field('x', u8)) },
      { kind: 'instructionNode', identifier: 'word', data: struct(field('tag', { kind: 'stringTypeNode', encoding: 'utf8' }, omitted({ kind: 'stringValueNode', string: 'go' })), field('x', u8)) },
      { kind: 'instructionNode', identifier: 'number', data: struct(field('tag', num('u16', 'be'), omitted({ kind: 'integerValueNode', value: `${0x676f}` })), field('x', u8)) },
    ],
  },
  additionalPrograms: [
    vaultOf('other', OTHER, { definedTypes: [defined('names', { kind: 'mapTypeNode', key: u8, value: u8, count: { kind: 'remainderCountNode' } })] }),
    vaultOf('third', CUSTOM),
  ],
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
  await pda(programId, getU32Encoder().encode(7)), await pda(OTHER, utf8('fixed')), await pda(RECEIVER, utf8('vault'), owner), address(55), address(56),
];
const data = joined([1], [5], [6], shortText.encode('hé'), getU16Encoder().encode(300), [9], f64(1));
const call = (rest) => `runBlocking { listInstructionAsync(owner = ${key(OWNER)}, receiver = ${key(RECEIVER)}, unknown = ${key(address(55))}, resolvedVault = ${key(address(56))}, w_ = 5u, r_ = 6u, v0_ = "hé", config = Config(300u), input = ${pkg}.types.EdgeInstruction(9u)${rest}) }`;
const quoted = (list) => `listOf(${list.map((s) => `"${s}"`).join(', ')})`;
const parse = '{ parseEdgeInstruction(it, it.programId)?.toInstruction(it.programId) }';
const sharedData = joined([2], getU64Encoder().encode(7), getU32Encoder().encode(2), getU16Encoder().encode(300));
const keys = getArrayEncoder(getAddressEncoder(), { size: getU8Encoder() });

const flags = (...bytes) => joined([3], owner, [bytes.length], bytes);
const choose = (rest) => `chooseInstruction(owner = ${key(OWNER)}, programIdArg = ${key(OWNER)}, flags = Flags(true, false)${rest})`;
const parsedAs = (what, expected, data, ix) => `same("${what}", ${expected === null ? null : `"${expected}"`}, parseEdgeInstruction(${ix}.withData("${data}"))?.let { it::class.simpleName })`;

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
  `same("PDA of another additional program", "${await pda(CUSTOM, utf8('vault'), owner)}", runBlocking { findThirdVaultPda(${key(OWNER)}).base58() })`,
  `instruction("optional accounts with a default", "${flags(1, 1, 0)}", ${quoted([OWNER, PROGRAM, OWNER])}, ${choose(', payer = null')}) ${parse}`,
  `instruction("optional accounts with a default, given", "${flags(1, 1, 0)}", ${quoted([OWNER, `${RECEIVER} signer writable`, PROGRAM])}, ${choose(`, payer = ${key(RECEIVER)}, copy = null`)}) ${parse}`,
  `instruction("left-out account that may sign", "04", ${quoted([OWNER])}, eitherInstruction(owner = ${key(OWNER)})) ${parse}`,
  parsedAs('data as the builder writes it', 'Choose', flags(1, 1, 0), choose(', payer = null')),
  parsedAs('bytes left over in a sized field', null, flags(1, 1, 0, 9), choose(', payer = null')),
  parsedAs('boolean that is not 0 or 1', null, flags(2, 1, 0), choose(', payer = null')),
  parsedAs('option that is not 0 or 1', null, flags(1, 2, 0), choose(', payer = null')),
  parsedAs('discriminator that starts like another one', null, '050207', 'narrowInstruction(7u)'),
  parsedAs('discriminators of the same size', 'Sell', '060207', 'sellInstruction(7u)'),
  `instruction("discriminator that is an enum", "000107", emptyList(), closeInstruction(7u)) ${parse}`,
  parsedAs('discriminator that is an enum, parsed', 'Close', '000107', 'closeInstruction(7u)'),
  `instruction("discriminator in one to three bytes", "ac0207", emptyList(), compactInstruction(7u)) ${parse}`,
  parsedAs('text and number that are the same bytes', null, '676f07', 'wordInstruction(7u)'),
  'same("boolean that is not 1", false, Flags.decode(byteArrayOf(2, 0)).on)',
  `account("enum number beyond an Int", "${joined(getU32Encoder().encode(4000000000), [5])}", Huge.Big(5u).encode()) { Huge.decode(it).encode() }`,
  'same("error code beyond an Int", EdgeError.TOO_BIG, EdgeError.fromCode(3406457176L))',
  'refused("text too long for its prefix") { Value.String("a".repeat(256)).encode() }',
  `refused("list too long for its prefix") { Value.List(List(256) { ${key(OWNER)} }).encode() }`,
];
writeFileSync(`${outDir}/codama/generated/programs/EdgeCasesTest.kt`, `// Generated by scripts/edge-cases.mjs with the encoders of @solana/kit. Do not edit.
package codama.generated.programs

import ${pkg}.accounts.Pool
import ${pkg}.accounts.Receipt
import ${pkg}.instructions.*
import ${pkg}.errors.EdgeError
import ${pkg}.pdas.findOtherVaultPda
import ${pkg}.pdas.findThirdVaultPda
import ${pkg}.types.*
import com.solana.publickey.SolanaPublicKey
import com.solana.transaction.TransactionInstruction
import kotlinx.coroutines.runBlocking
import kotlin.test.Test

class EdgeCasesTest {
    private fun TransactionInstruction.withData(hex: String) =
        TransactionInstruction(programId, accounts, hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray())

    @Test
    fun sameBytesAndAccounts() = SameAsJs.check {
${lines.map((l) => `        ${l}`).join('\n')}
    }
}
`);
const { program } = root;
console.log(`edge cases: ${program.instructions.length} instructions, ${program.definedTypes.length} types, ${program.accounts.length} accounts, 5 PDAs`);
