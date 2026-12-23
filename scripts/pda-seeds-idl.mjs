#!/usr/bin/env node
// A test-only Codama IDL with one PDA per kind of seed the renderer supports, so each code path is checked
// against Solana Kit (scripts/vectors.mjs), not only those Squads and the associated token program happen to use.
// Usage: node scripts/pda-seeds-idl.mjs <out.json>
import { writeFileSync } from 'node:fs';
import {
  bytesTypeNode, bytesValueNode, constantPdaSeedNode, constantPdaSeedNodeFromString, createFromRoot, fixedSizeTransformNode,
  integerTypeNode, integerValueNode, pdaNode, programIdValueNode, programNode, publicKeyTypeNode, publicKeyValueNode,
  rootNode, sizePrefixTransformNode, stringTypeNode, stringValueNode, variablePdaSeedNode,
} from 'codama';

const out = process.argv[2];
if (!out) { console.error('usage: node scripts/pda-seeds-idl.mjs <out.json>'); process.exit(1); }

const pdas = [
  pdaNode({ identifier: 'constantString', seeds: [constantPdaSeedNodeFromString('utf8', 'seed')] }),
  pdaNode({ identifier: 'constantBytes', seeds: [constantPdaSeedNode(bytesTypeNode(), bytesValueNode('base16', 'deadbeef00ff'))] }),
  pdaNode({ identifier: 'constantUtf8Bytes', seeds: [constantPdaSeedNode(bytesTypeNode(), bytesValueNode('utf8', 'héllo'))] }),
  pdaNode({ identifier: 'constantPublicKey', seeds: [constantPdaSeedNode(publicKeyTypeNode(), publicKeyValueNode('SysvarRent111111111111111111111111111111111'))] }),
  pdaNode({ identifier: 'constantNumber', seeds: [constantPdaSeedNode(integerTypeNode('u16', { endian: 'be' }), integerValueNode('513'))] }),
  pdaNode({ identifier: 'constantPrefixedString', seeds: [constantPdaSeedNode(stringTypeNode('utf8', { transforms: [sizePrefixTransformNode(integerTypeNode('u32'))] }), stringValueNode('héllo'))] }),
  pdaNode({ identifier: 'constantPrefixedBytes', seeds: [constantPdaSeedNode(bytesTypeNode({ transforms: [fixedSizeTransformNode(6), sizePrefixTransformNode(integerTypeNode('u16', { endian: 'be' }))] }), bytesValueNode('base16', 'deadbeef00ff'))] }),
  pdaNode({ identifier: 'programIdSeed', seeds: [constantPdaSeedNodeFromString('utf8', 'self'), constantPdaSeedNode(publicKeyTypeNode(), programIdValueNode())] }),
  pdaNode({ identifier: 'variableString', seeds: [variablePdaSeedNode('label', stringTypeNode('utf8'))] }),
  pdaNode({ identifier: 'variableBytes', seeds: [variablePdaSeedNode('raw', bytesTypeNode())] }),
  pdaNode({ identifier: 'variableNumbers', seeds: [
    variablePdaSeedNode('a', integerTypeNode('u16', { endian: 'be' })),
    variablePdaSeedNode('b', integerTypeNode('u32')),
    variablePdaSeedNode('c', integerTypeNode('i64')),
  ] }),
  pdaNode({ identifier: 'mixed', seeds: [
    constantPdaSeedNodeFromString('utf8', 'mix'),
    variablePdaSeedNode('owner', publicKeyTypeNode()),
    variablePdaSeedNode('id', integerTypeNode('u8')),
    variablePdaSeedNode('label', stringTypeNode('utf8')),
  ] }),
];

const program = programNode({ identifier: 'pdaSeeds', publicKey: 'Stake11111111111111111111111111111111111111', pdas });
writeFileSync(out, createFromRoot(rootNode(program)).getJson());
console.log(`Wrote ${pdas.length} test PDAs to ${out}`);
