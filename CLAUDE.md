# asm8

Intel 8080 two-pass assembler in a single file (`asm8.ts`), with CLI driver.

## Commands

- `bun test` — run all tests
- `bun run asm8.ts <file.asm> [--split] [-o <dir>]` — assemble a file
- `bun fmt` — format with prettier (`bunx --bun prettier --write`)
- `just bump` / `just tag` — release to npm: bump the patch version in a
  PR, then push the `vX.Y.Z` tag on main; GitHub Actions publishes with
  trusted publishing (see RELEASING.md)

## npm package

Published as `asm8080` on npmjs. Run via `npx asm8080` or `bunx asm8080`.

## Project layout

```text
asm8.ts                  assembler + CLI (single file, exports `asm()` and `cli()`)
bin/asm8.js              shebang wrapper for npx/node
dist/                    tsc build output (gitignored)
tests/asm8.test.ts       golden-file test: monitor.asm vs mon32.bin
tests/asm8-instructions.test.ts  all i8080 instruction encodings
target/monitor.asm       reference input (Radio-86RK monitor ROM)
target/mon32.bin         reference binary (2048 bytes, F800-FFFF)
docs/                    browser playground (GitHub Pages served from here)
  index.html             playground shell
  style.css              theme vars + layout
  playground.ts          editor glue (bundled to playground.js via `just playground`)
  conf.js                runtime-loaded per-deployment overrides (e.g.
                         `window.asm8EmulatorUrl = "../"`); loaded by
                         index.html before examples.js / playground.js
  examples.js            runtime-loaded manifest — sets `window.asm8Examples`,
                         loaded by index.html before playground.js; edit to change
                         the example dropdown in a deployment without rebuilding
  examples/*.asm         example sources — edit these directly, no rebuild needed
  build-info.ts          generated at build time; holds BUILD_TIME constant
MONITOR.md               RK86 monitor ROM jump table (F800–F833) + notes
sokoban.asm              reference copy of the sokoban source at repo root
                         (the playground fetches docs/examples/sokoban.asm)
```

## Architecture

Two-pass assembler. Pass 1 collects symbols (labels + equ), pass 2 emits bytes.
`asm(source: string)` returns `Section[]` where each section has `start`, `end`, `data`, and optional `name`.
A new section starts at each `org` directive. The `section name` directive names the current section (must be unique, must follow `org`).

Pass 1 records label addresses as it walks. `equ` expressions that reference
symbols not yet defined are queued, and after the main pass a fixpoint loop
repeatedly re-evaluates the queue until it's empty (progress made) or nothing
resolves (unresolved symbol / cycle — surfaced as `unknown symbol` at the
offending line). This makes forward references work for both label-to-label
and equ-to-equ chains. The only case that still fails is a `DS N` whose `N`
depends on a forward reference, since `DS` shifts subsequent label PCs during
pass 1.

Expressions use a recursive descent parser with C operator precedence:
`+`, `-`, `*`, `/`, `%`, `|`, `&`, `^`, `~`, `<<`, `>>`, `()`, `LOW()`, `HIGH()`.
Number literals support decimal (`255`), hexadecimal (`0FFh`), and binary
(`11111111b`). The `h` and `b` suffixes are case-insensitive; binary digits
must be `0` or `1`. Literals work wherever expressions are accepted.
`$` (or a lone `.`) evaluates to the current address: the start of the current instruction,
or, inside a `DB`/`DW` operand list, the address of the current item (each
item advances `$` by its own size, so `dw a, b-$` == `dw a` / `dw b-$`).

`align N [(F)]` pads to the next multiple of `N`. It shares the `DS` code
paths (`parseDs` / `countDs` / `dsBytes` / `dsData`), which take the
mnemonic to tell the two apart; in JSON its `data.kind` is `"ds"`.

Labels: `name:` or `name mnemonic …` — the colon is required when the
label is alone on a line, optional when followed by an instruction or
directive on the same line. A colonless label is recognized only when
the next token is a known mnemonic/directive; otherwise the line is
reported as `unknown mnemonic`.

Local labels: `@name` or `.name`, with or without colon under the same
rule. Stored as `<lastLabel>@name` or `<lastLabel>.name`, where
`<lastLabel>` is the most recent non-local label. References to
`@name` / `.name` resolve relative to the enclosing scope. When a
`.name` label stands alone, the colon is required to distinguish it
from directives like `.org` / `.db`.

### Conditional assembly: `.if` / `.else` / `.endif`

A flag-driven preprocessor expands these directives into i8080 jumps
before pass 1. `.if <flag>` emits a jump that skips the body when
`<flag>` is **false**. Supported flags: `Z NZ C NC PO PE P M`, plus
aliases `==` (→ `Z`) and `<>` (→ `NZ`). Blocks nest. The leading dot
is optional — `if` / `else` / `endif` work the same as `.if` / `.else`
/ `.endif`, matching the existing `org` / `.org` convention.

Examples:

```asm
; if A == 11h: mov a, b
    cpi 11h
    .if ==
      mov a, b
    .endif
```

```asm
; if A >= 10 (unsigned): mov a, b else mov a, c
    cpi 10
    .if NC
      mov a, b
    .else
      mov a, c
    .endif
```

```asm
; nested: retry until A == 0
retry:
    call read
    cpi 0
    .if NZ
      .if C
        jmp error
      .else
        jmp retry
      .endif
    .endif
```

The preprocessor generates local labels `@_if_<N>_else` and
`@_if_<N>_exit` under the enclosing non-local label; avoid using label
names starting with `@_if_`. Keep an entire `.if`/`.endif` block inside
a single non-local scope — introducing a new top-level label between
the jump and its target will break label resolution.

### File inclusion: `include` / `.include`

`include "path.asm"` (single, double or no quotes) inlines another file at
the include site, expanded during `preprocess()` so the rest of the
pipeline never sees that an include happened. Paths are resolved
relative to the **including** file's directory; nested includes follow
the same rule. Self- and circular-include chains are detected by an
include-stack of resolved absolute paths and surfaced as
`circular include: A -> B -> A`.

`PPLine` carries an optional `file` field, and `AsmError` does too.
Every catch-and-rethrow site in `preprocess`, pass 1, pass 2,
`collectSymbols`, `lineInfo`, and `lineJson` passes the current PPLine's
`file` into the new `AsmError`. `printAsmError` prefers `e.file` over
the top-level filename so an error in `bar.inc` line 2 reports
`bar.inc:2:1` instead of `main.asm:N`.

File I/O is injected via `AsmOptions.readInclude`, so the assembler core
stays pure. The CLI provides a `readFileSync`-based reader; the browser
playground supplies a reader that matches exact, case-sensitive open tab
names against their current contents (no path resolution). The Main selector defaults to active-tab assembly, or pins a specific tab as
the entry point while other tabs are edited. Its index is persisted under
`asm8-playground:main`; closing it restores active-tab mode. Binary downloads
use the main filename; `asm` downloads save the main file plus every tab
reachable through its include chain (`includeClosure` in `tab-includes.ts`). `LineInfo.file` lets the gutter show rows only for the visible tab; errors show the filename and only highlight the active
file. Filename edits trigger recompilation. The path resolution lives entirely in
the reader (CLI joins on `dirname(fromFile)`), not in `preprocess`.

```asm
        org 0
        include "defs.inc"   ; defines FOO
        mvi a, FOO
        hlt
        end
```

### Macros: `#define` / `#undef` / `#ifdef` / `#ifndef` / `#else` / `#endif`

C-preprocessor-style text macros, expanded per line in `preprocessImpl`
before `include` / `.if` / `.proc` are matched, so a macro may expand to
any of those. User-facing rules are in README.md. Names are
case-sensitive; `ctx.macros` is shared across includes, while the
`#ifdef` stack is per file. `#if` / `#elif` are rejected explicitly.

A line changed by expansion carries the original in `PPLine.src`
(`text` is the expanded code without the comment). Passes parse `text`
but must use `src` for `AsmError`, listing display and comments.
Directive lines and skipped branches are kept as `text: ""` + `src`, so
they still appear in the `.lst`. Lines with an expansion are exempt from
`MAX_STATEMENTS_PER_LINE`.

### Procedures: `.proc` / `.endp` / `.return`

A procedure auto-saves and restores register pairs around its body.
Syntax: `<name> .proc [reg, reg, ...]` where each register is one of
`PSW B D H` (the four pushable pairs); separators may be commas or
whitespace. The preprocessor emits the label, pushes in listed order
at entry, and pops in reverse order followed by `RET` at `.endp`.

`.return` is compiled as a jump to a single shared exit block emitted
at `.endp`: `JMP __proc_<N>_exit`, where `<N>` is a per-proc counter.
`.endp` emits `__proc_<N>_exit:` (only when at least one `.return` was
used) followed by the reverse pops and `RET`. Fall-through into `.endp`
lands on the same teardown. As a special case, when `.proc` has no
register list, `.return` degrades to a bare `RET` (1 byte) and no exit
label is emitted.

Procedures cannot nest. The leading dot is optional — `proc` / `endp`
/ `return` work the same as the dotted forms.

Examples:

```asm
; save PSW and HL, do work, auto-restore + RET at .endp
abc .proc psw, h
    lxi h, buf
    mov a, m
.endp
```

```asm
; early exit with .return
strlen .proc b, h
    mvi b, 0
loop:
    mov a, m
    cpi 0
    .if Z
      .return           ; pops H, B and returns — length in B
    .endif
    inr b
    inx h
    jmp loop
.endp
```

A plain `ret` (or conditional `rz`/`rnz`/…) inside a `.proc` body
skips the pops and corrupts the stack — use `.return` for early exit.

## Playground (`docs/`)

Single-page editor deployed via GitHub Pages at
[begoon.github.io/asm8](https://begoon.github.io/asm8/). Run locally with
`just playground` — it regenerates `docs/build-info.ts` (via `date`), then
`bun build docs/playground.ts --target=browser --format=esm` bundles
everything into `docs/playground.js`.

The **example list** is _not_ compiled into the bundle: `docs/examples.js`
is a plain `<script>` (loaded synchronously in `index.html` before the
module script) that assigns `window.asm8Examples = [{ name, filename }, ...]`.
`playground.ts` reads that global on startup and kicks off parallel
`fetch("examples/<name>.asm")` calls; the select / reset / init paths
`await ex.source` when they need the text. Editing `examples.js` (to add
or reorder entries, ship a different list per deployment) and editing the
`.asm` under `docs/examples/` both apply without rebuilding.

**Per-deployment overrides** live in `docs/conf.js`, a plain `<script>`
loaded before `examples.js` and the module bundle. It sets globals the
bundle reads on startup — currently just `window.asm8EmulatorUrl` to
point `run` at a same-origin emulator (see the run-path section below).
Default `conf.js` ships with the override commented out; deployments
edit it in place without rebuilding.

```js
// docs/conf.js — same-origin embed (e.g. svelte mirror at /asm/)
window.asm8EmulatorUrl = "../";
```

The editor is multi-tab. The open files form a **workspace**: "Without
project" (the original storage, which existing users already have) or a
named project. Storage lives in `docs/projects.ts` (pure, storage
injected, tested in `tests/playground-projects.test.ts`).

"Without project" keeps the pre-projects keys and format. **Never rename,
migrate or delete these keys** — older builds and existing users rely on
them:

- `asm8-playground:tabs` — JSON array of `{ filename, source }` plus
  optional `selectionStart`, `selectionEnd`, `scrollTop`, `scrollLeft`
  (the tab's caret and viewport, captured by `captureView()` on every
  edit, tab switch and `pagehide`; restored by `showTab()` so switching
  tabs or reloading lands where the user left off instead of at the end)
- `asm8-playground:active` — active tab index
- `asm8-playground:main` — main tab index, `""` for active-tab mode

Projects use only new keys, so older builds simply don't see them:

- `asm8-playground:projects` — JSON array of `{ id, name, created }`
- `asm8-playground:project:<id>` — JSON `{ tabs, active, main }`, same
  tab shape as above
- `asm8-playground:current-project` — open project id, `""` for none.
  An unknown id or unreadable project falls back to "Without project".

Project names are trimmed, unique ignoring case, and "Without project" is
reserved. The toolbar shows the open project's name as a button
(`#project-button`, sized to the name) that opens `#project-menu`
(projects, new / new from open files / rename / delete, download, open
file); `#project-download` downloads the workspace. The project file is
JSON `{ format: "asm8-project", version: 1, name, main, active, files:
[{ filename, source }] }` with `main` / `active` stored as filenames.
Opening a file always creates a new project (name disambiguated as
`Name (2)`), never overwrites. Failed saves (quota) show `#storage-error`
instead of being swallowed. `askPrompt()` is the in-page text-input
dialog, alongside `askConfirm()`.

Extra keys: `asm8-playground:theme` (`light`/`dark`, defaults to light) and
the legacy `asm8-playground:source` / `:filename` (read once for migration
from the pre-tabs single-file storage).

The build time is a fixed badge in the bottom-right corner (`#build-time`).

Conventions:

- Each tab has a unique `filename`. Commits (blur/Enter) on the filename
  input validate uniqueness and revert on clash; live typing updates the
  tab label without gating.
- Tabs that differ from any example render in green: `.tab.modified`
  gets `color: var(--ok)` (and an `--ok` top border when also active).
  Verbatim-example tabs (`.tab.example`) keep the default muted
  styling. The check is the same as the close-without-confirm rule —
  filename matches an `EXAMPLES` entry AND source is byte-identical to
  the fetched example text; disambiguated names like `foo-2.asm` fail
  the filename check and render as modified. The flag flips live on
  every source keystroke and every filename edit. Example sources are
  fetched asynchronously; until each resolves, tabs of that example
  render as `.modified`, then re-render as `.example` once the fetch
  lands.
- Loading an example always creates a new tab (disambiguated with
  `foo-2.asm` if needed).
- **Reset** replaces only the active tab with the `aloha` example
  (looked up by name in `EXAMPLES` — keep the name in sync if renamed).
  **Close** prompts for confirm when the tab's source is non-empty,
  unless the tab still matches an example verbatim (filename equals an
  `EXAMPLES` entry's filename AND source is byte-identical to the
  fetched example text — disambiguated names like `foo-2.asm` don't
  match, so they still prompt). Closing the last tab clears it in place
  instead of leaving zero tabs.
- **download**: `#download-btn` opens `#download-menu` (styled like the
  project menu) listing what gets written — `asm` (the main file plus its
  includes), or one of `rk` / `rkr` / `rks` / `pki` / `gam` / `bin`
  (assembled bytes, disabled until assembly succeeds). There is no
  persistent format selector; the old `asm8-playground:format` key is
  no longer read. Binary payloads
  cover `min(start)..max(end)` with gaps zero-filled (no leading
  zero-fill, so `org 3000h` programs stay compact). Tape formats add
  a 4-byte big-endian start/end header and an `E6 + 2-byte checksum`
  trailer (rk86CheckSum); `.pki` / `.gam` also prepend an `E6` sync
  byte. `.rks` uses little-endian start/end addresses and checksum,
  without sync bytes. `.bin` is the raw payload.
- **share** (`#bbcode-btn`) opens `#bbcode-modal` (80% of the
  viewport) with a forum post for phpBB (nedopc.org): a run link and the
  source in `[code]` blocks (main file plus includes, each titled in bold
  when there are several). The run link is
  `https://rk86.ru/?run=data:;name=<main>.rk;base64,<base64url .rk>`, always
  pointing at rk86.ru even from an embed. GitHub Pages answers 414 once the
  request reaches 8 KB, so links over `MAX_RUN_LINK_LENGTH` (8000) are
  refused and only the source is copied. Copy puts
  `[url=<link>]Запустить <main file>[/url]`, a blank line and the code on the
  clipboard. The link text (`#bbcode-link-text`, prefilled with
  `Запустить <main file>`) is editable, and the text area previews the
  whole post exactly as it is copied. Pure helpers live in `docs/share.ts`, tested in
  `tests/playground-share.test.ts`.
- **run** is wired to `.rk` regardless of the download format — the
  emulator's autoload handler only accepts that envelope.
  `Ctrl/Cmd+E` triggers it. Target URL is `EMULATOR_URL`, defaulting
  to `https://rk86.ru/beta/index.html`; a same-origin embed can
  override via `window.asm8EmulatorUrl = "../"` in `docs/conf.js`
  (loaded before the `<script type="module" src="playground.js">` tag).
  The run path autodetects origin:
  - **Same-origin** (e.g. the svelte mirror at `/asm/`): write
    `{ts, url: dataUrl}` JSON to `localStorage["asm8-handoff:<uuid>"]`
    and open `EMULATOR_URL?handoff=<uuid>`. The emulator's boot.ts
    reads + deletes the key one-shot. Avoids Chrome's ~2 MB query
    length cap (HTTP 431) for large programs. Stale keys older than
    1 h are swept on each write.
  - **Cross-origin** (standalone playground → rk86.ru): fall back to
    `EMULATOR_URL?run=<dataUrl>`. Works up to the browser's URL
    length limit.
- **load** (`#load-emu`) shares the exact same handoff path as **run**
  via `sendToEmulator(mode)`, but tells the emulator to load the
  assembled `.rk` into memory _without_ running it. The mode is carried
  by the query-param name: same-origin uses `?loadoff=<uuid>` (vs
  `?handoff=`), cross-origin uses `?load=<dataUrl>` (vs `?run=`). Like
  **run**, it's disabled until assembly succeeds.
- **upload** (`#upload-asm`) loads a local `.asm` file from disk into a
  new tab. It clicks a hidden `<input type="file" id="file-input">`;
  the change handler reads the file text, pushes a new tab (filename
  disambiguated via `uniqueFilename`), makes it active, and triggers a
  recompile. Always enabled — it doesn't depend on assembly state.

The in-page confirm modal replaces `window.confirm()` because Chrome
suppresses native dialogs when the originating tab isn't foregrounded.

`.editor` and `.source-wrap` use `overflow: clip`, not `hidden`. A
`hidden` box is still a scroll container, and the gutter / `hl-text`
overlays make it tens of thousands of pixels tall; the browser's
caret-reveal on Enter could scroll it, shifting the visible text up
relative to the textarea with nothing to reset it. `clip` can't be
scrolled at all. Any new wrapper around the editor should follow suit.

## CLI flags

- `--split` — one file per section (`name.bin` or `XXXX-XXXX.bin`)
- `--format <ext>` — output envelope for the single-file case. `bin`
  (default) emits the raw payload; `rk` / `rkr` / `pki` / `gam` wrap
  it as a Radio-86RK tape file. Layout:

  | ext           | bytes                                                                 |
  | ------------- | --------------------------------------------------------------------- |
  | `rk` / `rkr`  | `start_hi start_lo end_hi end_lo` ‖ payload ‖ `E6 cs_hi cs_lo`        |
  | `pki` / `gam` | `E6` ‖ `start_hi start_lo end_hi end_lo` ‖ payload ‖ `E6 cs_hi cs_lo` |

  Addresses are big-endian; `end` is **inclusive**. Checksum is
  `rk86CheckSum` (exported from `asm8.ts`): every byte except the
  last feeds both halves of a 16-bit sum (`lo += b, hi += b + carry`);
  the last byte adds only to the low half. For tape formats the
  payload is packed tight from `min(start)..max(end)` (no leading
  zero fill). `.bin` keeps its legacy "load at address 0" layout.
  Using a non-bin format together with `--split` when there's more
  than one section is a hard error.

  ```sh
  bun run asm8.ts prog.asm --format rk          # prog.rk
  bun run asm8.ts prog.asm --format gam -o out  # out/prog.gam
  ```

- `--trailer-padding [N]` — for tape envelopes (`rk` / `rkr` / `pki` /
  `gam`), insert `N` zero bytes between the payload and the `E6 cs_hi
cs_lo` trailer. `N` defaults to `2` when the flag is given without a
  number; omitting the flag preserves the legacy no-padding layout.
  No-op under `--format bin`. Padding is **not** fed through
  `rk86CheckSum` — the checksum is still computed over the payload
  alone, so `--trailer-padding` only changes file size and layout, not
  the trailer bytes.

  ```sh
  bun run asm8.ts prog.asm --format rk --trailer-padding     # 2 zeros
  bun run asm8.ts prog.asm --format rk --trailer-padding 5   # 5 zeros
  ```

- `-l` — generate listing (`.lst`) with addresses/hex bytes/source, symbol
  table (`.sym`), section map (`.map`), and structured listing (`.json`). The
  JSON is `{ version: 2, code, symbols, map }` — see README.md for the full
  schema; summary:
  - `version` — integer, currently `2`. Bumped on breaking schema changes.
  - `code` — array of per-statement entries. Fields (all optional except
    `line`): `line`, `addr`, `length`, `bytes` (string[]), `chars`
    (string[], 1:1 with bytes), `label`, `op`, `arg1`/`arg2` (typed operand
    objects: `{ text, type, value? }` where `type` ∈ `reg | regpair | imm8
| imm16 | addr16 | port8 | rst | name` and `value` is the i8080
    encoding index for reg/regpair or the evaluated number for numeric
    kinds), `data` (DB/DW = `{ kind, parts: [{ text, bytes, values, chars }] }`;
    DS = `{ kind: "ds", size, fill? }`), `comment`.
  - `symbols` — object mapping `NAME` (uppercased) to 4-digit hex address,
    sorted by name.
  - `map` — `{ sections: [{ start, end, size, name? }], total }` with addresses
    as 4-digit hex and sizes in bytes.

  Example (`MVI A, 42h` emits arg1 = `{text:"a",type:"reg",value:7}`, arg2 =
  `{text:"42h",type:"imm8",value:66}`; `DB 'Hi', 0` emits `data.parts =
[{text:"'Hi'",bytes:["48","69"],values:[72,105],chars:["H","i"]},
{text:"0",bytes:["00"],values:[0],chars:["."]}]`.)

- `-o <dir>` — output directory (created if needed)
- `-v` — print version from package.json
- `-h` — help

## Conventions

- One `let` per variable declaration (no comma-separated `let` chains)
- Format with prettier before committing
