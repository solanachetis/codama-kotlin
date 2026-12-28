# codama-kotlin

A **Codama renderer for Kotlin & Android** targeting [`com.solanamobile:web3-solana`](https://github.com/solana-mobile/web3-solana) — the official library used to build native Solana Mobile & **Solana Seeker** apps.

Given any **Codama IDL** or **Anchor IDL**, `codama-kotlin` generates a clean, typed Kotlin client with:

- **Typed instruction builders** (`fun transferCheckedInstruction(...)`) + **async PDA-resolving helpers** (`suspend fun ...InstructionAsync(...)` for `pdaValueNode` defaults)
- **Bidirectional instruction parsers** (`sealed class TokenInstruction` + `parseTokenInstruction(...)`) for transaction inspection / wallet guards
- **Account & defined-type codecs** (`encode()` / `decode()`, Anchor 8-byte discriminators, `sealed class` for data enums, `BigInteger` for `u128`/`i128`)
- **PDA finders** (`suspend fun find...Pda(...)`) matching `@solana/kit` seed derivation
- **Program error enums** (`fromCode(code)`)
- **Fail-fast safety**: stops with an explicit error on any unsupported Codama node instead of silently emitting wrong bytes
- **Your code is safe**: only files that `codama-kotlin` generated are ever replaced or deleted

---

## Verified Against Official Clients

The tests build each instruction with the generated Kotlin and with the official JavaScript client, then compare the data
bytes and the accounts (address, signer, writable). Where a parser exists, the instruction is also parsed and rebuilt.

| Program | Verification |
| :--- | :--- |
| **SPL Token** | **28 / 28 instructions** & all accounts (`Mint`, `Token`, `Multisig`) against `@solana-program/token` |
| **System** | **14 / 14 instructions** & the `Nonce` account against `@solana-program/system` |
| **Stake** | **17 / 17 instructions** & every state of the stake account against `@solana-program/stake` |
| **Address Lookup Table** | **5 / 5 instructions** (including the computed address) & the account against `@solana-program/address-lookup-table` |
| **Compute Budget** | **5 / 5 instructions** against `@solana-program/compute-budget` |
| **Memo** | **1 / 1 instruction** against `@solana-program/memo` |
| **Loader v3** | **6 / 8 instructions** against `@solana-program/loader-v3` 0.8.0, which is older than the current IDL for the rest |
| **Associated Token Account** | **2 / 4 instructions** against `@solana-program/token`, which does not have the current form of the others |
| **Config** | **1 / 1 instruction** against the encoders of `@solana/kit` (there is no official JavaScript client) |
| **Squads v4** (`squads_multisig_program`) | Anchor 8-byte discriminators, data enums, PDAs verified against mainnet/devnet (`ProgramConfig` matches on-chain address) |
| **PDA Seeds** (all seed kinds) | Constant & variable seeds (string, bytes, pubkey, numbers, programId) verified against `@solana/kit` |
| **128-bit integers** (`u128` / `i128`) | Little-endian & big-endian round-trip, boundary values (`0`, `2^128-1`, `-2^127`, `2^127-1`), and out-of-range checks |

A made-up program (`scripts/edge-cases.mjs`) also covers clashing names, small length prefixes, computed addresses and data that is a shared type.

CI regenerates every client from its IDL on every push and asserts `git diff --exit-code` before running the TypeScript, Kotlin/JVM, and Android build suites.

---

## Quickstart

```bash
npm install --save-dev --allow-git=root codama@rc github:solanachetis/codama-kotlin#codama-v2
```

Version 0.2 reads **Codama 2** and **Anchor** IDLs and needs Node.js 22.12 or later. Codama 2 is still a release candidate, hence the
`rc` tag: its final version is [planned for January 25, 2027 at the earliest](https://github.com/codama-idl/spec/issues/102).
`codama-kotlin` is installed from GitHub: it is not on the npm registry. This version is on the `codama-v2` branch; `main` holds
version 0.1, for Codama 1.x IDLs.
Coming from version 0.1? See [what changes](https://github.com/solanachetis/codama-kotlin/blob/codama-v2/CHANGELOG.md).

Convert a Codama 1.x IDL once with the official tool:

```bash
npm install --save-dev @codama/upgrade@rc
npx codama upgrade idl/token.json
```

An **Anchor** IDL needs no conversion: give the command the file that Anchor made (0.30 or later, or the older format). It is
converted on the fly by the official [`@codama/nodes-from-anchor`](https://github.com/codama-idl/codama/tree/main/packages/nodes-from-anchor).
An IDL older than Anchor 0.30 has to say the address of the program: add `"metadata": { "address": "<program id>" }` if it is
missing.

If you installed version 0.2 before it read Anchor IDLs, run the first `npm install` command again.

### 1. As a Codama Visitor (TypeScript / JavaScript)

```ts
import { readFileSync } from 'node:fs';
import { createFromRoot } from 'codama';
import { readIdl, renderVisitor } from 'codama-kotlin';

// A Codama 2 or an Anchor IDL
const idl = readIdl(readFileSync('idl/token.json', 'utf8'));
const codama = createFromRoot(idl);

codama.accept(
  renderVisitor('app/src/main/kotlin', {
    packageName: 'com.example.generated.token',
    // Optional: share one DataIo.kt across multiple generated programs
    runtimePackage: 'com.example.generated.runtime',
  }),
);
```

### 2. From the command line

```bash
# One program
npx codama-kotlin generate idl/token.json \
  --out app/src/main/kotlin \
  --package com.example.generated.token

# Several programs sharing one DataIo.kt: the first one writes it, the others reuse it
npx codama-kotlin generate idl/token.json \
  --out app/src/main/kotlin \
  --package com.example.generated.token \
  --runtime-package com.example.generated.runtime

npx codama-kotlin generate idl/squads.json \
  --out app/src/main/kotlin \
  --package com.example.generated.squads \
  --runtime-package com.example.generated.runtime \
  --no-emit-runtime
```

Or with the [Codama CLI](https://github.com/codama-idl/codama), in `codama.json`:

```json
{
  "idl": "idl/token.json",
  "scripts": {
    "kotlin": {
      "from": "codama-kotlin",
      "args": ["app/src/main/kotlin", { "packageName": "com.example.generated.token" }]
    }
  }
}
```

The app needs `com.solanamobile:web3-solana` (tested with 0.3.1).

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
npm run try-package   # Installs the package in an empty project and follows this README
npm run generate:all  # Regenerate every client and the comparison tests

cd kotlin-demo
./gradlew test        # Byte-for-byte SPL Token, Squads, PDA, Parser, 128-bit & Core tests
```

---

## Current Limits (Honest List)

- **Token-2022 is not supported yet:** its extensions, `zeroableOptionTypeNode`, `remainderOptionTypeNode`, `mapTypeNode` and `setTypeNode` are missing.
- **Not generated:** events, constants, sub-instructions, the data an instruction returns (`returnData`) and plugins other than `codama.resolver` are left out.
- **Left out too, because the bytes do not depend on it:** units, scales and ticks (a fixed-point number is its raw integer, a date its raw number), the `status` of an instruction (deprecated or not), `byteDeltas`, the links from an account to its type or PDA, and defaults that are not constants in shared types and accounts. Discriminator nodes are not read either: a discriminator is known by its constant field. One that has no constant is an ordinary parameter.
- **Refused for now:** text that is not UTF-8, text or structs with a fixed size, constant bytes that do not fill their fixed size, constants inside an enum variant, an enum written inside a field (share it as a type), custom numbers in an enum without data, `transforms` on a shared struct or enum itself (put them on the links to it), instruction or account data that is not a struct, lists that end with a marker (`sentinelCountNode`), an option directly inside an option, lists of extra accounts where only some of them sign, and an account or PDA seed named `program_id`.
- **Names follow the casing of Codama 2:** `transfer_tokens` becomes `transferTokens` and `getURL` becomes `getUrl`. Two names that become the same one are refused.
- **Parsers do not guess between discriminators:** when one starts like another one, neither instruction is recognized, nor is data that the builder would not write the same way. The comment of the parser lists the instructions it does not recognize, and the ones that nothing marks: their data may look like another instruction. When no instruction can be recognized, there is no parser.
- **Parsers read what the IDL describes:** extra accounts and different signer or writable flags are not reported, so a wallet guard must also look at the original instruction.
- **Codama 2 IDLs**, tested with the release candidate `2.0.0-rc.1`. Codama 1.x IDLs must be converted first (see Quickstart).
- **Anchor IDLs** are read by the command and by `readIdl`. Calling `rootNodeFromAnchor` yourself, or `codama run`, skips their checks and may give wrong code without a word. The client has what the IDL describes: when an old IDL lacks something, such as its PDAs, add it with Codama visitors after `readIdl`, as `scripts/anchor-to-codama.mjs` does for Squads. Refused: types with a custom serialization, `bytemuckunsafe` ones that are neither `repr(C, packed)` nor `repr(transparent)`, or that contain an enum, an option, a list, text or themselves, generic enums, an account or event also used as a type, type names with a path (`state::Foo`), and generic constants that are not plain numbers. An address whose seeds repeat the same account or argument, or have a number of more than one byte, even inside a type, is a parameter: Anchor does not write in which order the program puts these bytes.
- **Older Anchor format:** it does not say everything. Zero-copy accounts are not marked: if they have padding that is not a field, they are decoded wrong. Discriminators are computed from the names: `swap2` in the IDL may be `swap_2` in Rust, which gives another one. Accounts with a known name get the usual address by default, such as SPL Token for `tokenProgram`: give the other one for Token-2022.
- **`codama run` fails on Windows** in that release candidate, before it reaches the renderer: use the `codama-kotlin` command there.
- **Defaults that Kotlin does not compute** are required parameters. Among them: the ones only the app knows (payer, identity, resolvers, bumps), the address of a program (`programLinkNode`, `programIdValueNode`), lists and other values with several parts, PDAs written inside an account instead of linked (as the Anchor converter does for associated token accounts), and accounts computed from nested data, such as `config.fees[0]`. When such an account is optional, `null` leaves it out.
- **Additional programs:** only PDAs from `additionalPrograms` are generated (not their instructions), with the address of that program as the default `programId` even when an instruction gives another one, and not the ones whose seeds use a type of that program: those are refused.
- **"The program ID" as a seed** is not supported when the address belongs to another program, because the Codama specification and its official JavaScript renderer do not agree on which program it is. A PDA with another `programId` is refused; an account whose default changes the program is a required parameter.
- **Gradle plugin:** it is a separate project, [`codama-kotlin-gradle-plugin`](https://github.com/solanachetis/codama-kotlin-gradle-plugin).
- **Fail-fast:** everything that is not in this list either works or stops the generation with a message that says what is not supported.

---

## Repository Layout

```text
src/                           TypeScript Codama Visitor renderer & CLI
  index.ts                     Public API: readIdl, renderVisitor, getRenderMapVisitor, renderKotlinFiles
  cli.ts                       CLI entrypoint (`codama-kotlin generate ...`)
  anchor.ts                    Tells Codama and Anchor IDLs apart, converts the Anchor ones
  render.ts                    RootNode visitor & file emission
  fromV2.ts                    Reads Codama 2 nodes, refuses the ones it does not know
  types.ts                     Type mapping, u128/i128, structs, sealed enums
  instructions.ts              Sync/async instruction builders (pdaValueNode) & parsers
  pdas.ts                      PDA finders
  dataIo.ts                    Pure Kotlin DataWriter / DataReader (LE/BE + 128-bit)
test/                          Node unit tests for the Codama visitor
idl/                           Official SPL Token, Squads v4 (Anchor), and PDA seed IDLs
scripts/                       Anchor->Codama conversion, official JS reference vectors & trial of the package
kotlin-demo/                   Gradle project: generated clients & byte-for-byte test suite
android-demo/                  Android / Seeker sample app signing Squads via MWA
.github/workflows/ci.yml       Typecheck, visitor tests, regeneration diff check, trial of the package, JVM + Android builds
```

---

## Reference Examples Included (`kotlin-demo`)

In addition to the generated clients, `kotlin-demo/src/main/kotlin/` includes hand-written reference utilities used by `android-demo` and community apps (such as [Seeker Wallet Guard](https://github.com/solanachetis/seeker-wallet-guard)):

- **`core/`** — `SolanaRpc.kt`, `LegacyTransaction.kt`, `TransactionReader.kt` (legacy, v0, and v1 / SIMD-0385), `WalletHealth.kt`, `ExampleScam.kt`, `DevnetTestApproval.kt`.
- **`safety/`** — `TransactionGuard.kt` & `GuardTexts.kt` (EN/FR), built on top of the generated instruction parsers.

## License

[MIT](LICENSE), except the IDLs of other projects and the clients made from them: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
