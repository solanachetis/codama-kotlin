# Third-party notices

The code of codama-kotlin is under the [MIT License](LICENSE). This repository also contains files that come from other
projects. They describe Solana programs, and serve as examples and tests. None of them is in the npm package.

## SPL Token

- **Files:** `idl/token.json`, and the Kotlin client made from it in `kotlin-demo/src/main/kotlin/codama/generated/token/`.
- **Source:** `idl.json` of [solana-program/token](https://github.com/solana-program/token/blob/f5285693a93135a144e24859c84d26ac20037a3a/idl.json),
  commit `f5285693a9`.
- **License:** [Apache License 2.0](licenses/Apache-2.0.txt).
- **Modified:** the IDL was converted from Codama 1 to Codama 2, then codama-kotlin generated the Kotlin client.

## Squads v4

- **Files:** `idl/squads/squads_multisig_program.anchor.json`, `idl/squads.json`, and the Kotlin client made from them in
  `kotlin-demo/src/main/kotlin/codama/generated/squads/`.
- **Source:** `idl/squads_multisig_program.json` of the npm package
  [`@sqds/multisig`](https://www.npmjs.com/package/@sqds/multisig/v/2.1.4) 2.1.4, published by Squads. The Anchor IDL is the same
  file, byte for byte.
- **License:** MIT, as the `package.json` of that package says. The package holds no license text and no copyright line.
  The same file is also in the repository [Squads-Protocol/v4](https://github.com/Squads-Protocol/v4), which is under the
  AGPL-3.0.
- **Modified:** `idl/squads.json` is the Anchor IDL converted to Codama, with the PDAs of `idl/squads/pdas.mjs` added.
  codama-kotlin then generated the Kotlin client.

## Other Solana programs

- **Files:** the IDLs of `idl/programs/`, and the Kotlin clients made from them in
  `kotlin-demo/src/test/kotlin/codama/generated/programs/`.
- **Source, license and changes:** see [`idl/programs/README.md`](idl/programs/README.md). Apache License 2.0.

codama-kotlin is not affiliated with these projects.
