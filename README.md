# codama-kotlin

[![CI](https://github.com/solanachetis/codama-kotlin/actions/workflows/ci.yml/badge.svg)](https://github.com/solanachetis/codama-kotlin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A **Codama renderer for Kotlin & Android** targeting [`com.solanamobile:web3-solana`](https://github.com/solana-mobile/web3-solana) — the official library used to build native Solana Mobile & **Solana Seeker** apps.

Given any **Codama IDL** (or Anchor IDL converted via `@codama/nodes-from-anchor`), `codama-kotlin` generates a clean, typed Kotlin client with:

- **Typed instruction builders** (`fun transferCheckedInstruction(...)`) + **async PDA-resolving helpers** (`suspend fun ...InstructionAsync(...)` for `pdaValueNode` defaults)
- **Bidirectional instruction parsers** (`sealed class TokenInstruction` + `parseTokenInstruction(...)`) for transaction inspection / wallet guards
- **Account & defined-type codecs** (`encode()` / `decode()`, Anchor 8-byte discriminators, `sealed class` for data enums, `BigInteger` for `u128`/`i128`)
- **PDA finders** (`suspend fun find...Pda(...)`) matching `@solana/kit` seed derivation
- **Program error enums** (`fromCode(code)`)
- **Fail-fast safety**: stops with an explicit error on any unsupported Codama node instead of silently emitting wrong bytes

---

## Verified Against Official Clients

| Program | Verification |
| :--- | :--- |
| **SPL Token** (`solana-program/token`) | **28 / 28 instructions** & all accounts (`Mint`, `Token`, `Multisig`) verified **byte-for-byte** against `@solana-program/token` (JS) |
| **Squads v4** (`squads_multisig_program`) | Anchor 8-byte discriminators, data enums, PDAs verified against mainnet/devnet (`ProgramConfig` matches on-chain address) |
| **PDA Seeds** (all seed kinds) | Constant & variable seeds (string, bytes, pubkey, numbers, programId) verified against `@solana/kit` |
| **128-bit integers** (`u128` / `i128`) | Little-endian & big-endian round-trip, boundary values (`0`, `2^128-1`, `-2^127`, `2^127-1`), and out-of-range checks |

CI regenerates every client from its IDL on every push and asserts `git diff --exit-code` before running the TypeScript, Kotlin/JVM, and Android build suites.

---

## Quickstart

### 1. As a Codama Visitor (TypeScript / JavaScript)

```ts
import { readFileSync } from 'node:fs';
import { createFromRoot, type RootNode } from 'codama';
import { renderVisitor } from 'codama-kotlin';

const idl = JSON.parse(readFileSync('idl/token.json', 'utf8')) as RootNode;
const codama = createFromRoot(idl);

codama.accept(
  renderVisitor('src/main/kotlin', {
    packageName: 'com.example.generated.token',
    // Optional: share one DataIo.kt across multiple generated programs
    runtimePackage: 'com.example.generated.runtime',
  }),
);
```

### 2. From the CLI

```bash
npm run build

# Generate a standalone client
node dist/cli.js generate idl/token.json \
  --out kotlin-demo/src/main/kotlin \
  --package codama.generated.token

# Or share a single DataIo.kt runtime across multiple programs
node dist/cli.js generate idl/token.json \
  --out app/src/main/kotlin \
  --package com.example.token \
  --runtime-package com.example.codama

node dist/cli.js generate idl/squads.json \
  --out app/src/main/kotlin \
  --package com.example.squads \
  --runtime-package com.example.codama \
  --no-emit-runtime
```

### 3. Use in Android / Solana Seeker (with Mobile Wallet Adapter)

```kotlin
val ix = transferCheckedInstruction(
    source = myTokenAccount,
    mint = usdcMint,
    destination = theirTokenAccount,
    authority = myWallet,       // signs via Mobile Wallet Adapter / Seeker Connect
    amount = 1_500_000uL,       // 1.5 USDC
    decimals = 6u,
)

// For instructions with PDA-defaulted accounts, use the generated async helper:
// val ix = depositInstructionAsync(owner = myWallet, amount = 1_000_000uL)
```

---

## Running Tests Locally

```bash
npm ci
npm run typecheck
npm test              # TypeScript Codama Visitor & codegen tests
npm run generate:all  # Regenerate Token, Squads v4, and PDA seed clients

cd kotlin-demo
./gradlew test        # Byte-for-byte SPL Token, Squads, PDA, Parser, 128-bit & Core tests
```

---

## Current Limits (Honest List)

- **Types not yet supported:** `mapTypeNode`, `setTypeNode`, `tupleTypeNode`, Token-2022 TLV extensions.
- **Additional programs:** only PDAs from `additionalPrograms` are generated (not their instructions).
- **Gradle plugin:** not yet packaged as a Gradle plugin — run the Codama visitor / CLI and commit or wire a Gradle exec task.
- **Fail-fast guarantee:** any unsupported node fails generation cleanly with a list of missing node kinds.

---

## Repository Layout

```text
src/                           TypeScript Codama Visitor renderer & CLI
  index.ts                     Public API: renderVisitor, getRenderMapVisitor, renderKotlinFiles
  cli.ts                       CLI entrypoint (`codama-kotlin generate ...`)
  render.ts                    RootNode visitor & file emission
  types.ts                     Type mapping, u128/i128, structs, sealed enums
  instructions.ts              Sync/async instruction builders (pdaValueNode) & parsers
  pdas.ts                      PDA finders
  dataIo.ts                    Pure Kotlin DataWriter / DataReader (LE/BE + 128-bit)
test/                          Node unit tests for the Codama visitor
idl/                           Official SPL Token, Squads v4 (Anchor), and PDA seed IDLs
scripts/                       Anchor->Codama conversion & official JS reference vectors
kotlin-demo/                   Gradle project: generated clients & byte-for-byte test suite
android-demo/                  Android / Seeker sample app signing Squads via MWA
.github/workflows/ci.yml       Typecheck, visitor tests, regeneration diff check, JVM + Android builds
```

---

## Reference Examples Included (`kotlin-demo`)

In addition to the generated clients, `kotlin-demo/src/main/kotlin/` includes hand-written reference utilities used by `android-demo` and community apps (such as [Seeker Wallet Guard](https://github.com/solanachetis/seeker-wallet-guard)):

- **`core/`** — `SolanaRpc.kt`, `LegacyTransaction.kt`, `TransactionReader.kt` (legacy, v0, and v1 / SIMD-0385), `WalletHealth.kt`, `ExampleScam.kt`, `DevnetTestApproval.kt`.
- **`safety/`** — `TransactionGuard.kt` & `GuardTexts.kt` (EN/FR), built on top of the generated instruction parsers.

## License

[MIT](LICENSE), except the IDLs of other projects and the clients made from them: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## SolanaChetis Seeker Toolkit

Part of a modular set of open-source tools for building and testing Solana Seeker apps:

- [`mwa-test-kit`](https://github.com/solanachetis/mwa-test-kit) — Fake MWA 2.0 / Seeker Connect wallet for JVM & Android tests
- [`solana-explain`](https://github.com/solanachetis/solana-explain) — Plain-language Solana transaction explainer (EN/FR + Compose sheet)
- [`sgt-kotlin`](https://github.com/solanachetis/sgt-kotlin) — Seeker Genesis Token (SGT) & Sign-In With Solana (SIWS) verification
- [`jupiter-kotlin`](https://github.com/solanachetis/jupiter-kotlin) — Typed Kotlin client for Jupiter APIs with MWA signing bridge
- [`skr-kotlin`](https://github.com/solanachetis/skr-kotlin) — Read-only `.skr` Seeker domain resolver
- [`codama-kotlin`](https://github.com/solanachetis/codama-kotlin) & [`codama-kotlin-gradle-plugin`](https://github.com/solanachetis/codama-kotlin-gradle-plugin) — Codama-to-Kotlin client generator
- [`seeker-preflight`](https://github.com/solanachetis/seeker-preflight) — Pre-submission CLI & GitHub Action for the Solana dApp Store
