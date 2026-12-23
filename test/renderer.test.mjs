import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFromRoot } from 'codama';
import { getRenderMapVisitor } from '../dist/index.js';

function minimalRoot(overrides = {}) {
  return {
    kind: 'rootNode',
    standard: 'codama',
    version: '2.0.0',
    program: {
      kind: 'programNode',
      identifier: 'demoVault',
      publicKey: '11111111111111111111111111111111',
      version: '0.1.0',
      accounts: [],
      instructions: [],
      definedTypes: [],
      errors: [],
      pdas: [],
      ...overrides,
    },
    additionalPrograms: [],
  };
}

describe('codama-kotlin visitor', () => {
  it('supports u128 and i128 mapped to java.math.BigInteger', () => {
    const root = minimalRoot({
      accounts: [
        {
          kind: 'accountNode',
          identifier: 'poolState',
          data: {
            kind: 'structTypeNode',
            fields: [
              { kind: 'structFieldTypeNode', identifier: 'liquidity', type: { kind: 'integerTypeNode', format: 'u128', endian: 'le' } },
              { kind: 'structFieldTypeNode', identifier: 'delta', type: { kind: 'integerTypeNode', format: 'i128', endian: 'be' } },
            ],
          },
        },
      ],
    });

    const files = createFromRoot(root).accept(
      getRenderMapVisitor({ packageName: 'codama.test.defi' }),
    );
    const poolFile = [...files.entries()].find(([k]) => k.endsWith('PoolState.kt'))?.[1];
    assert.ok(poolFile, 'PoolState.kt should be generated');
    assert.match(poolFile, /import java\.math\.BigInteger/);
    assert.match(poolFile, /val liquidity: BigInteger,/);
    assert.match(poolFile, /val delta: BigInteger,/);
    assert.match(poolFile, /w\.u128\(liquidity, bigEndian = false\)/);
    assert.match(poolFile, /w\.i128\(delta, bigEndian = true\)/);
    assert.match(poolFile, /r\.u128\(bigEndian = false\)/);
    assert.match(poolFile, /r\.i128\(bigEndian = true\)/);
  });

  it('generates async instruction helper for pdaValueNode account defaults', () => {
    const root = minimalRoot({
      pdas: [
        {
          kind: 'pdaNode',
          identifier: 'vault',
          seeds: [
            { kind: 'constantPdaSeedNode', type: { kind: 'stringTypeNode', encoding: 'utf8' }, value: { kind: 'stringValueNode', string: 'vault' } },
            { kind: 'variablePdaSeedNode', identifier: 'owner', type: { kind: 'publicKeyTypeNode' } },
          ],
        },
      ],
      instructions: [
        {
          kind: 'instructionNode',
          identifier: 'deposit',
          accounts: [
            { kind: 'instructionAccountNode', identifier: 'owner', isWritable: true, isSigner: true, isOptional: false },
            {
              kind: 'instructionAccountNode',
              identifier: 'vault',
              isWritable: true,
              isSigner: false,
              isOptional: false,
              defaultValue: {
                kind: 'pdaValueNode',
                pda: { kind: 'pdaLinkNode', identifier: 'vault' },
                seeds: [
                  { kind: 'pdaSeedValueNode', identifier: 'owner', value: { kind: 'accountValueNode', identifier: 'owner' } },
                ],
              },
            },
          ],
          data: {
            kind: 'structTypeNode',
            fields: [
              {
                kind: 'structFieldTypeNode',
                identifier: 'discriminator',
                type: { kind: 'integerTypeNode', format: 'u8' },
                defaultValue: { kind: 'integerValueNode', value: '1' },
                defaultValueStrategy: 'omitted',
              },
              { kind: 'structFieldTypeNode', identifier: 'amount', type: { kind: 'integerTypeNode', format: 'u64' } },
            ],
          },
        },
      ],
    });

    const files = createFromRoot(root).accept(
      getRenderMapVisitor({ packageName: 'codama.test.vault' }),
    );
    const depositFile = [...files.entries()].find(([k]) => k.endsWith('Deposit.kt'))?.[1];
    assert.ok(depositFile, 'Deposit.kt should be generated');
    assert.match(depositFile, /import codama\.test\.vault\.pdas\.findVaultPda/);
    assert.match(depositFile, /fun depositInstruction\(/);
    assert.match(depositFile, /suspend fun depositInstructionAsync\(/);
    assert.match(depositFile, /vault: SolanaPublicKey\? = null,/);
    assert.match(depositFile, /val resolvedVault = vault \?: findVaultPda\(owner = owner, programId = programId\)\n/);
  });

  it('supports shared runtimePackage without duplicating DataIo.kt', () => {
    const root = minimalRoot();

    const first = createFromRoot(root).accept(
      getRenderMapVisitor({
        packageName: 'codama.test.prog1',
        runtimePackage: 'codama.test.runtime',
        emitRuntime: true,
      }),
    );
    const dataIoEntry = [...first.entries()].find(([k]) => k.endsWith('DataIo.kt'));
    assert.ok(dataIoEntry, 'DataIo.kt should be emitted in runtime package');
    assert.match(dataIoEntry[0], /runtime[\\/]DataIo\.kt$/);
    assert.match(dataIoEntry[1], /^class DataWriter /m);
    assert.doesNotMatch(dataIoEntry[1], /internal class DataWriter/);

    const second = createFromRoot(root).accept(
      getRenderMapVisitor({
        packageName: 'codama.test.prog2',
        runtimePackage: 'codama.test.runtime',
        emitRuntime: false,
      }),
    );
    const secondDataIo = [...second.keys()].find((k) => k.endsWith('DataIo.kt'));
    assert.equal(secondDataIo, undefined, 'DataIo.kt should not be duplicated when emitRuntime is false');
  });

  it('fails fast on unsupported Codama nodes', () => {
    const root = minimalRoot({
      definedTypes: [
        {
          kind: 'definedTypeNode',
          identifier: 'weird',
          type: { kind: 'mapTypeNode' },
        },
      ],
    });

    assert.throws(
      () => createFromRoot(root).accept(getRenderMapVisitor({ packageName: 'codama.test.fail' })),
      /Unsupported Codama nodes/,
    );
  });
});
