# Changelog

`codama-kotlin` is installed from GitHub. It is not on the npm registry. Version 0.1 is on the `main` branch, 0.2 on `codama-v2`.

## 0.2.0-rc.0

Reads **Codama 2**. Tested with the candidate declared on 2026-12-14 (`codama` 2.0.0-rc.1).

### Moving from 0.1

1. Use Node.js 22.12 or later, as Codama 2 does.
2. Install the new versions: `npm install --save-dev --allow-git=root codama@rc github:solanachetis/codama-kotlin#codama-v2`.
3. Convert each Codama 1.x IDL once: `npm install --save-dev @codama/upgrade@rc`, then `npx codama upgrade idl/program.json`.
   An Anchor IDL no longer has to be converted: give it to the command as it is (an older one may need the address of the program, see the README).
4. Generate the Kotlin again. The command and the options are the same.
5. Fix what Kotlin then reports, if anything:
   - An account that may or may not sign has a new parameter, such as `authorityIsSigner`. Its default value does what 0.1
     did. The classes that the parsers return have it too.
   - An optional account whose default Kotlin cannot compute has to be given, even as `null`. Example: `payer` in
     `createAccountAllowPrefundInstruction` of the System program.
   - Names follow the casing of Codama 2: `getURL` becomes `getUrl`.

### Changed

- Codama 1.x IDLs are refused with the command that converts them.
- An IDL that would give wrong bytes, a wrong address or wrong accounts now stops the generation with a message. The README
  lists what is refused.
- Decoders read a boolean as `true` only when it is 1, and refuse an option whose tag is neither 0 nor 1.
- Parsers recognize neither of two instructions whose discriminators start alike, and only accept data that the builder would
  write the same way.
- `find...Pda` has no default `programId` when an instruction derives the address with another program than the one of the IDL.
- Only files that `codama-kotlin` generated are ever replaced or deleted.

### Added

- The command, and `readIdl` for scripts, read Anchor IDLs (0.30 or later, and the older format) without converting them first.
- Works with `codama run` (not on Windows yet: see the README).
- Clients for the System, Stake, Address Lookup Table, Compute Budget, Memo, Config, Loader v3 and Associated Token Account
  programs, compared with their official JavaScript clients (only in part for the last two).
- Tuples, compact lengths (`shortU16`), and instruction or account data that is a shared type.

### Fixed

- The address of a PDA with a constant seed that has a length prefix.
- The generated `Async` helpers.
- Enums with data and custom numbers: 0.1 numbered the variants 0, 1, 2… without a word.
- Constant numbers in structs: 0.1 wrote Kotlin that does not compile.
- Lists and texts too long for their length prefix are refused instead of being written wrong.
- Error codes and enum numbers beyond the range of an `Int`.
