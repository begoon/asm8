# asm8080

Intel 8080 two-pass assembler written in TypeScript.

Built primarily to assemble the Radio-86RK monitor ROM, but works with any Intel 8080 source.

## Playground

Try it in the browser: **[begoon.github.io/asm8](https://begoon.github.io/asm8/)**

- Live assembly listing — addresses and hex bytes appear in the gutter, wrap at four bytes (click `…` for the full dump).
- Multi-tab editor. Each tab holds its own filename and source; all tabs and the active index persist in `localStorage`.
- Built-in example list is **runtime-loaded** from `docs/examples.js`, a plain `<script>` that assigns `window.asm8Examples = [{ name, filename }, ...]` before the bundle runs. A different deployment (e.g. the copy embedded in [rk86-js-v2-svelte](https://github.com/begoon/rk86-js-v2-svelte)) can ship a different dropdown without rebuilding `playground.js` — just edit `examples.js`. Loading an example always opens a new tab.
- **upload** button loads the assembled `.rk` into the emulator _without_ running it (same handoff path as **run**, but `?load=` / `?loadoff=` instead of `?run=` / `?handoff=`). Disabled until assembly succeeds.
- **download as** dropdown picks the output — `.asm` (default, writes the current source) or one of `.rk` / `.rkr` / `.pki` / `.gam` / `.bin` (writes the assembled bytes). Tape formats prepend a 4-byte big-endian start/end header (plus an extra `E6h` sync byte for `.pki` / `.gam`) and append `E6 + 2-byte checksum`. Binary payloads are always packed tight (`min(start)..max(end)`, gaps zero-filled), so `org 3000h` programs stay compact. The choice is persisted in `localStorage`.
- **run** button (or `Ctrl/Cmd+R`) boots the assembled `.rk` in the emulator. Cross-origin (standalone playground → [rk86.ru](https://rk86.ru)) passes the file as a `data:` URL in `?run=`; same-origin embeds hand off through `localStorage["asm8-handoff:<uuid>"]` + `?handoff=<uuid>` to avoid Chrome's URL-length cap on large programs. A same-origin embed activates that path by setting `window.asm8EmulatorUrl = "../"` in `index.html` before the module script.
- Dark / light theme toggle.

Build locally with `just playground` — regenerates `docs/build-info.ts` and bundles `docs/playground.ts` with Bun.

## Install

```sh
npm install asm8080
```

## CLI

Run directly from npm (no install required):

```sh
npx asm8080 <source.asm> [more.asm ...] [--split] [--format <ext>] [-l] [-o <dir>]
bunx asm8080 <source.asm> [more.asm ...] [--split] [--format <ext>] [-l] [-o <dir>]
```

Multiple input files are concatenated in the order given and assembled as if they were one file. The first filename determines the output `<base>`.

Options:

- `--split` — one file per section, named `<base>-<sectionname>.bin` (or `<base>-XXXX-XXXX.bin` for unnamed sections). If there is only one section, it's written as `<base>.<format>`.
- `--format <ext>` — output envelope for the single-file case. `bin` (default) emits the raw payload; `rk` / `rkr` / `pki` / `gam` wrap it as a Radio-86RK tape file:

  | ext          | layout                                                                |
  | ------------ | --------------------------------------------------------------------- |
  | `rk`, `rkr`  | `start_hi start_lo end_hi end_lo` ‖ payload ‖ `E6 cs_hi cs_lo`        |
  | `pki`, `gam` | `E6` ‖ `start_hi start_lo end_hi end_lo` ‖ payload ‖ `E6 cs_hi cs_lo` |

  Addresses are big-endian and `end` is **inclusive**. Checksum is the monitor's `chksum` routine (`F82Ah`) — every byte except the last feeds both halves of a 16-bit sum (`lo += b, hi += b + carry`); the last byte adds to the low half only. For tape formats the payload is packed tight from `min(start)..max(end)` (no leading zero fill). `.bin` keeps its legacy "load at address 0" layout. Combining a non-bin format with `--split` and more than one section is a hard error.

- `--trailer-padding [N]` — inject `N` zero bytes between the payload and the `E6 cs_hi cs_lo` trailer of a tape-file envelope (`rk` / `rkr` / `pki` / `gam`). Useful when a loader needs a quiet gap before re-syncing on the checksum marker. `N` defaults to `2` when the flag is given without a number; omitting the flag entirely yields the legacy no-padding layout. Ignored for `--format bin`. Padding is **not** included in the checksum.

  ```sh
  bun run asm8.ts prog.asm --format rk --trailer-padding       # 2 zeros
  bun run asm8.ts prog.asm --format rk --trailer-padding 5     # 5 zeros
  ```

- `-l` — generate listing (`.lst`), symbol table (`.sym`), section map (`.map`), and structured listing (`.json`) files
- `-o <dir>` — output directory (created if needed)
- `-v`, `--version` — print version
- `-h`, `--help` — show help

Default output is a single file `<base>.bin` containing all sections placed at their addresses, with zeros filling any gaps (including in front of the first section if its ORG isn't 0). The file is sized to the end of the last section — not padded to 64 KB. Overlapping sections are an error. With `--split`, each section is written as a separate file without padding.

```sh
bunx asm8080 prog.asm --format rk          # prog.rk
bunx asm8080 prog.asm --format gam -o out  # out/prog.gam
```

A section map is printed to stdout:

```text
F800-FFFF  2048 bytes
```

With `-l`, a listing file (`.lst`) and a symbol table file (`.sym`) are generated alongside the binary output. Each source line in `.lst` is prefixed with its address and emitted bytes:

```text
F800: C3 36 F8      start:           jmp  entry_start
F803: 3E 8A                          mvi  a, 8Ah
```

The `.sym` file contains one symbol per line, sorted alphabetically:

```text
ENTRY_START              F836
START                    F800
```

The `.map` file summarizes the section layout:

```text
F800-FFFF   2048 bytes

Total: 2048 bytes in 1 section
```

The `.json` file contains the same information in a machine-readable form, split into `code`, `symbols`, and `map`, with a top-level `version` field:

```json
{
  "version": 2,
  "code": [
    {
      "line": 4,
      "label": "start",
      "op": "mvi",
      "addr": "0100",
      "length": 2,
      "bytes": ["3E", "42"],
      "chars": [">", "B"],
      "arg1": { "text": "a", "type": "reg", "value": 7 },
      "arg2": { "text": "42h", "type": "imm8", "value": 66 },
      "comment": "; load"
    },
    {
      "line": 7,
      "label": "msg",
      "op": "db",
      "addr": "0106",
      "length": 3,
      "bytes": ["48", "69", "00"],
      "chars": ["H", "i", "."],
      "data": {
        "kind": "db",
        "parts": [
          {
            "text": "'Hi'",
            "bytes": ["48", "69"],
            "values": [72, 105],
            "chars": ["H", "i"]
          },
          { "text": "0", "bytes": ["00"], "values": [0], "chars": ["."] }
        ]
      }
    }
  ],
  "symbols": { "MSG": "0106", "START": "0100" },
  "map": {
    "sections": [{ "start": "0100", "end": "0108", "size": 9 }],
    "total": 9
  }
}
```

### `code` entries

Every entry has `line` (1-based source line). The rest is optional and applies where meaningful:

- `addr` — 4-char hex address of the instruction or directive
- `length` — bytes produced by this line
- `bytes` — 2-char hex per emitted byte, one element per byte
- `chars` — printable char per byte (1:1 with `bytes`, `"."` for non-printable)
- `label`, `op` (lowercase), `comment` (`;`-prefixed, verbatim)
- `arg1` / `arg2` — see **Argument shape** below (instructions, `org`, `equ`, `section`)
- `data` — see **Data directives** below (`db` / `dw` / `ds`)

### Argument shape

Each instruction operand is an object:

```ts
{
  text: string,          // verbatim operand text from the source
  type: "reg" | "regpair" | "imm8" | "imm16"
      | "addr16" | "port8" | "rst" | "name",
  value?: number         // evaluated numeric value (absent for type "name")
}
```

`value` semantics per `type`:

| type      | value                                                                       |
| --------- | --------------------------------------------------------------------------- |
| `reg`     | i8080 3-bit register field: B=0, C=1, D=2, E=3, H=4, L=5, M=6, A=7          |
| `regpair` | i8080 2-bit `rp` field: BC=0, DE=1, HL=2, SP=3, PSW=3 (use `text` to split) |
| `imm8`    | 8-bit immediate (`MVI`, `ADI` …, `CPI`)                                     |
| `imm16`   | 16-bit immediate (`LXI rp, n16`; also used for `ORG`, `EQU`)                |
| `addr16`  | 16-bit absolute address (`JMP`, `CALL`, conditional J*/C*, `LDA`/`STA`, …)  |
| `port8`   | 8-bit port number (`IN`, `OUT`)                                             |
| `rst`     | RST vector index 0..7                                                       |
| `name`    | identifier (section name); no `value` emitted                               |

Example: `LXI H, 1234h` →

```json
"arg1": { "text": "H",     "type": "regpair", "value": 2 },
"arg2": { "text": "1234h", "type": "imm16",   "value": 4660 }
```

SP and PSW share encoding `3`; disambiguate by reading `text` or `op`.

### Data directives (`db` / `dw` / `ds`)

`db` and `dw` produce a `parts` array, one element per comma-separated source segment. Each part:

```ts
{
  text: string,      // verbatim source fragment
  bytes: string[],   // 2-char hex bytes (DW is little-endian: "dw 1234h" -> ["34","12"])
  values: number[],  // db: byte values (0..255);  dw: word values (0..65535)
  chars: string[]    // 1:1 with bytes, "." for non-printable
}
```

`ds` and `align` have no literal bytes (both use `kind: "ds"`, with the padding length as `size` for `align`) — instead:

```json
"data": { "kind": "ds", "size": 16 }          // ds 16
"data": { "kind": "ds", "size": 16, "fill": 255 }  // ds 16 (0FFh)
```

### Versioning

The top-level `"version": 2` field is stable. Future schema changes will bump this number; consumers should read `version` and branch on it.

## API

```ts
import { asm } from "asm8080";

const sections = asm(source);
// Section[] — each section has: start, end, data, name?
```

Each `org` directive creates a new section. The `section name` directive names it.

## Assembler features

- Two-pass assembly. Forward references resolve for both labels and `equ`
  (including chained `equ`-to-`equ` expressions — unresolved entries are
  iteratively re-evaluated to a fixpoint after the first pass)
- Case-insensitive mnemonics, registers, and symbols
- All documented Intel 8080 instructions
- Directives: `org`, `section`, `db`, `dw`, `ds`, `align`, `equ`, `end`, `include`, `if` / `else` / `endif`, `proc` / `endp` / `return` — each may also be written with a leading dot (`.org`, `.db`, etc.) for compatibility with other assemblers
- Text macros and build-time conditions: `#define`, `#undef`, `#ifdef`, `#ifndef`, `#else`, `#endif` (see below)
- `include "path.asm"` — inline another source file at this point. The quotes may be left out when the path has no spaces or quotes: `include path.asm`. Macros are expanded in an unquoted path, but not in a quoted one. The path is resolved relative to the **including** file's directory; nested includes follow the same rule. Self- and circular-include chains are rejected. Errors inside an included file report that file's path and line. In the web playground, the quoted name instead matches an open tab exactly (case-sensitive, with no path resolution), using its current contents. The **Main** selector defaults to the active tab. Select a specific main file to keep assembling it while editing included tabs; their gutters show addresses in that assembly, and run/load/binary downloads use the main file. Source downloads save the main file and every tab reachable through its include chain, one download per file. The selection is remembered across reloads; closing the main file returns to active-tab mode. Included fragments should omit `end`, which terminates the entire assembly. Library callers provide `AsmOptions.readInclude` to enable includes.

  ```asm
  ; main.asm
        org 0
        include "defs.inc"   ; defines FOO
        mvi a, FOO
        hlt
        end
  ```

- `ds N` reserves `N` bytes filled with 0; `ds N (F)` reserves `N` bytes filled with byte value `F`
- `align N` pads with 0 up to the next address that is a multiple of `N`, and emits nothing if the address is already aligned; `align N (F)` pads with byte value `F`. `N` is any number from 1 to 8000h, typically a power of two, and like the `ds` count it cannot depend on a forward reference. The padding stays in the current section. A label on the same line gets the address **before** the padding, so put the label on the next line:

  ```asm
          align 256
  table:  db 1, 2, 3           ; table is at xx00h
  ```

- Number formats: decimal (`255`), hex with `h` suffix (`0FFh`), binary with `b` suffix (`11111111b`). Suffixes are case-insensitive; for example, `mvi a,011b` loads `3`. Hex digits without the suffix (`0FF`) are an error, not zero. 8-bit immediates accept `-256..255`, so `mvi e,-1` emits `0FFh`.

  Binary literals accept only `0` and `1` before the `b` or `B` suffix;
  leading zeros are optional. They work in instruction operands, directives,
  equates, and expressions. Invalid digits (`102b`) and values outside an
  instruction's operand range (`mvi a,100000000b`, which is 256) are errors.

  ```asm
  MASK    equ 11110000b
          org 0
          mvi a,011b           ; emits 3E 03
          ani MASK | 1B        ; emits E6 F1
          db 0b,11111111B      ; emits 00 FF
          dw 100000000b        ; emits 00 01 (little-endian)
  ```

- Character literals: `'A'` (usable anywhere a byte value is expected)
- Strings in `db`: `db "hello"` or `db 'hello'`
- Escape sequences in strings and character literals: `\\`, `\"`, `\'`, `\n` (0Ah), `\r` (0Dh), `\t` (09h), `\0` (00h). Example: `db "line\r\n", '\0'`. Unknown escapes like `\x` are an error.
- Expressions: `+`, `-`, `*`, `/`, `%`, `|`, `&`, `^`, `~`, `<<`, `>>`, `()` with C precedence
- `LOW(expr)` / `HIGH(expr)` — extract low or high byte of a 16-bit value
- `$` or a lone `.` — current address, so `jnz .-2` is the same as `jnz $-2`. In an instruction it is the address of the instruction; inside a `db` / `dw` operand list it is the address of the current item, so `dw 1000, 2000-$` assembles exactly like `dw 1000` followed by `dw 2000-$` (the fig-FORTH `dw zbran, label-$` idiom works as intended)
- Local labels: `@name:` or `.name:` — scoped to the most recent non-local label. `foo: ... @loop:` defines the symbol `foo@loop`; `foo: ... .loop:` defines `foo.loop`. Within `foo`'s scope, `jmp @loop` / `jmp .loop` resolves to that symbol. A colon is required, just as for normal labels (this also disambiguates `.loop:` from directives like `.org` / `.db`).

```asm
  delay:
            mvi b, 10
  @loop:    dcr b
            jnz @loop
            ret

  delay2:
            mvi b, 10
  .loop:    dcr b
            jnz .loop
            ret
```

- Multiple statements per line joined with `/` or `\` (spaces required on both sides), up to 10 per line:

```asm
  push h / push b / push d
  pop  d \ pop  b \ pop  h
```

The two separators are interchangeable and can be mixed on the same line. To disambiguate from division, the split only fires when a valid instruction name (or directive, optionally dotted) follows the separator. So `mvi a, 10 / 2` is still treated as division (`10 / 2 = 5`).

### Conditional assembly: `.if` / `.else` / `.endif`

A flag-driven preprocessor expands these into i8080 conditional jumps. `.if <flag>` skips the body when `<flag>` is **false**. Supported flags: `Z NZ C NC PO PE P M`, plus aliases `==` (→ `Z`) and `<>` (→ `NZ`). Blocks nest. The leading dot is optional — `if` / `else` / `endif` work the same.

```asm
; if A == 11h: mov a, b
        cpi 11h
        .if ==
          mov a, b
        .endif

; if A >= 10 (unsigned): mov a, b else mov a, c
        cpi 10
        .if NC
          mov a, b
        .else
          mov a, c
        .endif
```

Each `.if` reserves label names `@_if_<N>_else` / `@_if_<N>_exit` under the enclosing non-local label, so avoid label names starting with `@_if_`. Keep an entire `.if`/`.endif` block inside a single non-local scope — introducing a new top-level label between the jump and its target will break label resolution.

### Macros: `#define` / `#undef`

`#define` gives a name to a piece of text, with C preprocessor rules:

```asm
#define PUTC 0f809h
#define PRINT(ch) mvi c, ch \ call PUTC
#define PRINT2(a, b) PRINT(a) \ PRINT(b)

        org 0
        PRINT2('O', 'K')     ; mvi c,'O' / call / mvi c,'K' / call
        jmp 0f86ch
```

- A macro with parameters needs `(` right after its name in the definition. It is expanded only when used with parentheses, so `BDOS(9)` and a label `BDOS` can coexist.
- Use `\` to put several statements in one macro. The limit of 10 statements per line does not apply to expanded lines. A definition must fit on one line.
- Names are **case-sensitive**, unlike labels and mnemonics.
- Strings, comments, numbers and local labels (`@name`, `.name`) are never replaced.
- Substitution is textual: with `#define N 2+3`, `N*2` is `2+3*2`. Write `#define N (2+3)`, and use parentheses around parameters too.
- A macro applies from its definition onwards, including in files included later. Changing a macro requires `#undef NAME` first; repeating an identical definition is allowed.
- A macro is not expanded inside its own expansion.
- A label inside a macro body is defined on every use, so using such a macro twice in the same scope is a duplicate symbol error.

Listings and error messages show the line as written, not the expanded text.

### Build-time conditions: `#ifdef` / `#ifndef` / `#else` / `#endif`

These include or leave out source lines depending on whether a macro is defined. Unlike `.if`, which emits jumps and tests CPU flags at run time, they emit no code.

```asm
#define WITH_DELAY

#ifdef WITH_DELAY
        call delay
#else
        nop
#endif
```

Blocks nest, and must be closed in the file where they were opened. Only `#define` names are tested, not labels or `equ` symbols. `#if` and `#elif` are not supported. An `#ifndef` guard makes a file safe to include twice:

```asm
#ifndef DEFS_INC
#define DEFS_INC
FOO     equ 5
#endif
```

### Procedures: `.proc` / `.endp` / `.return`

A procedure auto-saves and restores register pairs around its body. Syntax: `<name> .proc [reg, reg, ...]` where each register is one of `PSW B D H` (the four pushable pairs); separators may be commas or whitespace. The preprocessor emits the label, pushes in listed order at entry, and pops in reverse order followed by `RET` at `.endp`. Procedures cannot nest. The leading dot is optional — `proc` / `endp` / `return` work the same.

`.return` compiles to a jump to a shared exit block at `.endp` that does the reverse pops and `RET`. As a special case, when `.proc` has no register list, `.return` degrades to a bare `RET`. A plain `ret` (or conditional `rz`/`rnz`/…) inside a `.proc` body skips the pops and corrupts the stack — use `.return` for early exit.

```asm
; save PSW and HL, do work, auto-restore + RET at .endp
abc     .proc psw, h
        lxi h, buf
        mov a, m
        .endp

; early exit with .return — length in B on exit
strlen  .proc b, h
        mvi b, 0
loop:   mov a, m
        cpi 0
        .if Z
          .return
        .endif
        inr b
        inx h
        jmp loop
        .endp
```

## Tests

```sh
bun test
```

- `tests/asm8.test.ts` — assembles `monitor.asm` and verifies byte-identical output against `mon32.bin`
- `tests/asm8-instructions.test.ts` — exercises all 8080 instruction encodings, directives, expressions, labels, and edge cases

## Reference files

- `target/monitor.asm` — Radio-86RK monitor ROM source
- `target/mon32.bin` — expected binary output (2048 bytes, F800-FFFF)

## License

MIT
