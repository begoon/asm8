# Changelog

## 1.0.36 — 2026-12-28

- Add C-style text macros and build-time conditions: `#define` (with
  optional parameters), `#undef`, `#ifdef`, `#ifndef`, `#else` and
  `#endif`. Use `\` to put several statements in one macro, as in
  `#define BDOS(fn) mvi c, fn \ call bdos`. Listings and errors show the
  line as written. Available in the CLI, npm package and playground,
  which has a new "macros" example.
- Add `align N` and `align N (F)`: pad with 0 or `F` to the next multiple
  of `N` without starting a new section.
- `include` accepts a filename without quotes (`include defs.inc`), and a
  lone `.` in an expression means the current address, like `$`.
- Playground projects: a project is a named set of open files. The
  **Project** button in the toolbar switches between "Without project"
  and saved projects and can create, rename (with validation) and delete
  them (with confirmation). "Without project" is the existing storage, so
  files saved before projects keep working unchanged, including in older
  builds. The download button next to it saves the open files as a
  `.asm8.json` project file; "Open project file…" loads one as a new
  project. Failed browser saves now show an error instead of being lost
  silently.
- Playground: the build time moved to a small badge in the bottom-right
  corner, and the "asm8" title is gone to give the toolbar more room.
- Playground: the download format is chosen from a menu on the
  **download** button instead of a permanent selector.
- Playground: a **share** button prepares a forum post: a link that runs
  the program at rk86.ru (the assembled `.rk` is inside the link, so it
  needs no server) and the source in `[code]` blocks, copied together to
  the clipboard. Programs whose link would exceed 8000 characters (the
  rk86.ru server limit) get the source only.

## 1.0.35 — 2026-10-31

- Add binary number literals with a case-insensitive `b` suffix:
  `mvi a,011b` emits `3E 03`. Binary literals work in expressions,
  equates, and data directives, including `db 11111111B` and
  `dw 100000000b`. Invalid digits and out-of-range instruction operands
  are rejected. Available in the npm package and browser playground.

## 1.0.32 — 2026-09-13

- `$` inside a `DB` / `DW` operand list now evaluates to the address of
  the current item instead of the address of the directive. Previously
  `dw 1000, 2000-$` assembled differently from `dw 1000` followed by
  `dw 2000-$`, which broke the fig-FORTH branch idiom
  `DW ZBRAN,LABEL-$` (the offset must be relative to the offset word
  itself, which is where `IP` points when `BRAN1` adds it). Reported on
  the forum against the playground.

  ```asm
          org 088Bh
          dw ZBRAN, ULES1-$     ; was 0Eh (0899h-088Bh), now 0Ch (0899h-088Dh)
  ```

  `$` in instructions is unchanged (address of the instruction), and the
  JSON listing `data.parts[].values` reflect the per-item addresses.

## 1.0.30 — 2026-05-26

- Validate instruction operands instead of silently encoding garbage.
  The encoder used `REG8[...]` / `REG_PAIR[...]` lookups directly, so
  unknown register names returned `undefined` and `undefined | opcode`
  coerced to the opcode itself — `mov foo, bar` silently encoded as
  `MOV B,B`, `ldax a` as `LDAX B`, `mov m, m` as `HLT`. Immediates were
  masked with `& 0xff` with no range check, and operand counts weren't
  enforced (`nop dick` assembled as `NOP`). Unknown registers, wrong
  operand counts, out-of-range immediates (8/16-bit), `LDAX`/`STAX`
  with anything other than `B`/`D`, `MOV M,M`, and `RST` outside `0..7`
  now all produce errors at the offending line.

  ```text
  $ bun run asm8.ts bad.asm
  bad.asm:2:1: error: MOV: invalid register 'foo' (expected B C D E H L M A)
    mov foo, bar
    ^
  bad.asm:3:1: error: MVI: 8-bit value out of range: 333333
    mvi a, 333333
    ^
  bad.asm:4:1: error: RST: vector out of range 0..7: 11111111
    rst 11111111
    ^
  ```

## 1.0.28 — 2026-05-16

- Fix off-by-one for labels that follow a `db` string containing an
  escape sequence. Pass 1's `countDb()` was using the raw character
  count (`op.length - 2`), while pass 2 emits decoded bytes through
  `decodeString()`. So `"\\-/|"` counted as 5 in pass 1 but 4 in pass
  2, shifting every later label by one. Both passes now agree.

  ```asm
        db "\\-/|"         ; 4 bytes (\, -, /, |) in both passes
  target: nop              ; lands at +4, not +5
  ```

- Detect duplicate symbols. Defining the same label or `equ` name
  twice (in any combination, case-insensitive) now produces a clear
  error at the offending line instead of silently rebinding to the
  later definition. Forward-referenced equs are caught while still
  pending; local labels are checked per scope, so `foo@loop` and
  `bar@loop` remain distinct.

  ```text
  $ bun run asm8.ts dup.asm
  dup.asm:3:1: error: duplicate symbol: foo
    foo:    hlt
    ^
  ```

## 1.0.27 — 2026-05-16

- Add `include` / `.include` directive. Inlines another source file at
  the directive site; paths resolve relative to the **including**
  file's directory (nested includes follow the same rule). Self- and
  circular-include chains are detected and rejected. Errors inside an
  included file report that file's path and line.

  ```asm
        org 0
        include "defs.inc"   ; defines FOO
        mvi a, FOO
        hlt
        end
  ```

  File I/O is injected via the new `AsmOptions.readInclude`, so the
  assembler core stays pure. The CLI wires `readFileSync`; the
  browser playground passes nothing, so an `include` there throws
  "include is not supported in this environment".

- Support C-style escape sequences in string and char literals:
  `\\`, `\"`, `\'`, `\n` (0Ah), `\r` (0Dh), `\t` (09h), `\0` (00h).
  Unknown escapes (like `\x`) are an error.

  ```asm
        db "line\r\n", '\0'
  ```

- Accept `\` as an alternative to `/` for joining multiple statements
  on one line. The two separators are interchangeable and may mix on
  the same line.

  ```asm
        push h / push b / push d
        pop  d \ pop  b \ pop  h
  ```

- README now documents the existing `.if` / `.else` / `.endif` and
  `.proc` / `.endp` / `.return` constructs that were previously only
  in CLAUDE.md.

## 1.0.24 — 2026-04-21

- Add `--format <ext>` CLI option for the single-file output case.
  `bin` (default) keeps the legacy "load at address 0" layout;
  `rk` / `rkr` / `pki` / `gam` wrap the payload in the Radio-86RK
  tape-file envelope — 4-byte big-endian header with `start..end`
  (end inclusive), payload packed tight to `min(start)..max(end)`,
  then `E6` + 2-byte checksum. `pki` / `gam` additionally prepend
  an `E6` sync byte. Combining a non-bin format with `--split` and
  multiple sections is a hard error.

  ```sh
  bunx asm8080 prog.asm --format rk          # prog.rk
  bunx asm8080 prog.asm --format gam -o out  # out/prog.gam
  ```

- Export `rk86CheckSum(v)` and
  `wrapRk86File(payload, start, end, format)` from `asm8.ts`. The
  checksum matches the RK86 monitor's `chksum` (`F82Ah`): every
  byte except the last feeds both halves of a 16-bit sum
  (`lo += b, hi += b + carry`); the last byte only adds to the low
  half. Verified byte-for-byte against real `.GAM` tape files.

  ```ts
  import { rk86CheckSum, wrapRk86File } from "asm8080";

  const payload = new Uint8Array([0x21, 0x00, 0x00]); // lxi h, 0
  rk86CheckSum(payload); // 0x2121
  wrapRk86File(payload, 0x3000, 0x3002, "rk");
  //   [30 00 30 02  21 00 00  E6 21 21]
  ```

- Playground: merged the two download buttons into one **download**
  button + **as** `<select>` with `.asm` (default — writes the current
  source), `.rk`, `.rkr`, `.pki`, `.gam`, and `.bin`. Choice persists
  under `asm8-playground:format`. `.asm` is always enabled; binary
  formats require a successful assembly. Playground `.bin` no longer
  zero-fills from address 0 — it matches the tape payload (packed
  `min(start)..max(end)`).

- Playground run path: same-origin embeds now hand the `.rk` off
  through `localStorage["asm8-handoff:<uuid>"]` and open the emulator
  with `?handoff=<uuid>`, sidestepping Chrome's ~2 MB query-length
  cap (HTTP 431) for large programs. Cross-origin deployments (the
  standalone asm8 playground on GitHub Pages targeting rk86.ru) fall
  back to the existing `?run=<dataUrl>`. The emulator target defaults
  to `https://rk86.ru/beta/index.html`; same-origin embeds override
  it via `window.asm8EmulatorUrl = "../"` in `index.html` before the
  `<script type="module" src="playground.js">` tag. Stale handoff
  keys (>1 h old) are swept on each write.

- Playground examples list is now a runtime-loaded manifest instead
  of a bundled import: `docs/examples.js` (plain `<script>`) sets
  `window.asm8Examples = [{ name, filename }, ...]` and is loaded by
  `index.html` before `playground.js`. Deployments can ship a
  different example list (or reorder / relabel entries) just by
  editing `examples.js` — no rebuild. Bundle shrank ~700 B as a
  side effect.

## 1.0.23 — 2026-04-20

- Playground: add `volcano` and `lestnica` examples; rename `hello` to
  `aloha` in the example menu; drop the standalone `proc / endp / return`
  entry (the `proc-ret.asm` and `proc-jmp.asm` entries cover it). The
  Reset button now defaults to `aloha`.

## 1.0.22 — 2026-04-19

- `.return` codegen: instead of inlining the pop-sequence + `RET` at
  each early-exit site, `.return` now emits `JMP __proc_<N>_exit` and
  `.endp` emits a shared `__proc_<N>_exit:` label followed by the pops
  and `RET`. When the `.proc` has no register list, `.return` degrades
  to a bare `RET` (1 byte) and no exit label is emitted. Fall-through
  to `.endp` still produces pops + `RET` as before.
- `equ` now resolves forward references. Previously the expression was
  evaluated at its source position and any symbol defined later failed
  with "unknown symbol". Unresolved `equ`s are queued during pass 1
  and iteratively resolved to a fixpoint, so chains like
  `A equ B + 1 / B equ C * 2 / C equ 3` work regardless of order.
  Genuine cycles still error at the offending line.

## 1.0.21 — 2026-04-19

- Add `.proc` / `.endp` / `.return` directives for register-saving
  procedures. `<name> .proc [PSW, B, D, H]` emits the label and pushes
  the listed pairs; `.endp` pops them in reverse and emits `RET`.
  `.return` performs the same pop-and-return sequence for early exit.
  Procedures cannot nest; a raw `ret` inside the body skips the pops
  and corrupts the stack — use `.return` instead.
- All preprocessor directives (`.if` / `.else` / `.endif` / `.proc` /
  `.endp` / `.return`) now accept the leading dot as optional,
  matching the existing `org` / `.org` convention — `foo proc h` and
  `if Z` work just like `foo .proc h` and `.if Z`.

  ```asm
  strlen .proc b, h
      mvi b, 0
  loop:
      mov a, m
      cpi 0
      .if Z
        .return
      .endif
      inr b
      inx h
      jmp loop
  .endp
  ```

## 1.0.20 — 2026-04-19

- Add `.if` / `.else` / `.endif` directives. `.if <flag>` skips the
  body when the flag is false, where `<flag>` is one of
  `Z NZ C NC PO PE P M`, or the aliases `==` (Z) and `<>` (NZ).
  Blocks nest. The preprocessor expands them into i8080 jumps and
  local labels (`@_if_<N>_else` / `@_if_<N>_exit`) before pass 1,
  preserving original line numbers in error messages. Keep a block
  within a single non-local scope.

  ```asm
      cpi 11h
      .if ==
        mov a, b
      .else
        mov a, c
      .endif
  ```

  Nested example — classify A into <10 / 10-19 / >=20:

  ```asm
  classify:
      cpi 20
      .if NC                ; A >= 20
        mvi b, 2
      .else
        cpi 10
        .if NC              ; 10 <= A < 20
          mvi b, 1
        .else               ; A < 10
          mvi b, 0
        .endif
      .endif
      ret
  ```

## 1.0.19 — 2026-04-19

- Loosen label-colon requirement: a label preceding an instruction or
  directive on the same line may omit the colon
  (e.g. `start mov a, b`, `@loop jmp @loop`, `msg db 'hi'`). A label
  alone on a line still requires a colon — a bare unknown token remains
  an `unknown mnemonic` error, preserving typo detection. A label is
  recognized only when the next token is a known mnemonic/directive.
- Fix: `foo: equ 42` now correctly defines `foo = 42` (previously it
  silently set `foo` to the current PC).

## 1.0.18 — 2026-04-18

- Add local labels: `@name:` and `.name:` scope to the most recent
  non-local label (e.g. `foo: ... @loop:` defines `foo@loop`; `foo: ... .loop:`
  defines `foo.loop`). Colon is required on definition — this also
  distinguishes `.loop:` from directives like `.org` / `.db`.
- Add `$` symbol: evaluates to the current address in any expression.
- Fix: `equ` labels no longer reset the local-label scope, so
  `len equ $ - .start` correctly references `.start` in the enclosing scope.
