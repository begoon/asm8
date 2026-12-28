import { asm, AsmError, lineInfo, type LineInfo, type Section } from "../asm8";
import { BUILD_TIME } from "./build-info";
import { makePanelDraggable } from "./inline-panel";
import {
  createProject,
  currentProjectId,
  deleteProject,
  exportProject,
  listProjects,
  loadLegacyWorkspace,
  loadProjectWorkspace,
  nextProjectName,
  NO_PROJECT_NAME,
  parseProjectFile,
  renameProject,
  saveWorkspace,
  setCurrentProjectId,
  sortProjects,
  uniqueProjectName,
  validateProjectName,
  type Workspace,
} from "./projects";
import {
  bbcodePost,
  bbcodeSources,
  MAX_RUN_LINK_LENGTH,
  runLink,
} from "./share";
import { includeClosure, tabIncludeOptions } from "./tab-includes";

// The "Example" dropdown is populated from a runtime-loaded manifest —
// docs/examples.js defines `window.asm8Examples` as
// `[{ name, filename }, ...]` and is loaded by a classic `<script>` tag
// before this module runs. Each entry's `source` is a Promise kicked off
// immediately so tab-switching feels instant.
interface Example {
  name: string;
  filename: string;
  source: Promise<string>;
  resolvedSource?: string;
}
interface ExampleManifestEntry {
  name: string;
  filename: string;
}

type EmulatorMode = "run" | "load";
interface EmulatorProgram {
  bytes: Uint8Array;
  filename: string;
  mode: EmulatorMode;
}

interface InlineEmulatorControls {
  readonly paused: boolean;
  setPaused(paused: boolean): void;
  restartProgram(): Promise<void>;
  reset(): void;
}

declare global {
  interface Window {
    asm8Examples?: ExampleManifestEntry[];
    asm8EmulatorUrl?: string;
    asm8InlineEmulator?: (
      mount: HTMLElement,
      program: EmulatorProgram,
    ) => Promise<InlineEmulatorControls | void>;
  }
}

const fetchExample = (f: string): Promise<string> =>
  fetch(`examples/${f}`).then((r) => r.text());

const EXAMPLES: Example[] = (window.asm8Examples ?? []).map((e) => {
  const ex: Example = {
    name: e.name,
    filename: e.filename,
    source: fetchExample(e.filename),
  };
  ex.source.then(
    (s) => {
      ex.resolvedSource = s;
      renderTabs();
    },
    () => {},
  );
  return ex;
});

function tabMatchesExample(t: Tab): boolean {
  const ex = EXAMPLES.find((e) => e.filename === t.filename);
  return !!ex && ex.resolvedSource === t.source;
}

const STORAGE_KEY = "asm8-playground:source";
const FILENAME_KEY = "asm8-playground:filename";
const THEME_KEY = "asm8-playground:theme";
const EMULATOR_DESTINATION_KEY = "asm8-playground:emulator-destination";
const DEFAULT_FILENAME = "program.asm";

type OutputFormat = "asm" | "bin" | "rk" | "rkr" | "rks" | "pki" | "gam";
// The download menu, in display order: the source first, then the
// assembled program in each envelope.
const DOWNLOAD_FORMATS: readonly { format: OutputFormat; label: string }[] = [
  { format: "asm", label: "Source (.asm)" },
  { format: "rk", label: "Tape .rk" },
  { format: "rkr", label: "Tape .rkr" },
  { format: "rks", label: "Tape .rks" },
  { format: "pki", label: "Tape .pki" },
  { format: "gam", label: "Tape .gam" },
  { format: "bin", label: "Raw binary (.bin)" },
];

interface Tab {
  filename: string;
  source: string;
  // Per-tab caret/viewport, restored when the tab is shown again.
  selectionStart?: number;
  selectionEnd?: number;
  scrollTop?: number;
  scrollLeft?: number;
}

let tabs: Tab[] = [];
let active = 0;
let main: number | null = null;
// The open project's id, or null for "Without project" (the original,
// pre-projects storage keys).
let currentProject: string | null = null;

type Theme = "dark" | "light";

function applyTheme(t: Theme) {
  const light = t === "light";
  document.documentElement.classList.toggle("theme-light", light);
  const label = light ? "Switch to dark theme" : "Switch to light theme";
  themeBtn.setAttribute("aria-label", label);
  themeBtn.title = label;
}

function currentTheme(): Theme {
  return document.documentElement.classList.contains("theme-light")
    ? "light"
    : "dark";
}

function saveTheme(t: Theme) {
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {}
}

const source = document.getElementById("source") as HTMLTextAreaElement;
const gutter = document.getElementById("gutter") as HTMLDivElement;
const highlight = document.getElementById("highlight") as HTMLDivElement;
const hlText = document.getElementById("hl-text") as HTMLPreElement;
const errorEl = document.getElementById("error") as HTMLDivElement;
const select = document.getElementById("example") as HTMLSelectElement;
const modal = document.getElementById("modal") as HTMLDivElement;
const modalContent = document.getElementById("modal-content") as HTMLPreElement;
const confirmModal = document.getElementById("confirm-modal") as HTMLDivElement;
const confirmMessage = document.getElementById(
  "confirm-message",
) as HTMLParagraphElement;
const confirmOk = document.getElementById("confirm-ok") as HTMLButtonElement;
const confirmCancel = document.getElementById(
  "confirm-cancel",
) as HTMLButtonElement;
const loadEmuBtn = document.getElementById("load-emu") as HTMLButtonElement;
const uploadBtn = document.getElementById("upload-asm") as HTMLButtonElement;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const downloadBtn = document.getElementById(
  "download-btn",
) as HTMLButtonElement;
const downloadMenu = document.getElementById("download-menu") as HTMLDivElement;
const bbcodeButton = document.getElementById("bbcode-btn") as HTMLButtonElement;
const bbcodeModal = document.getElementById("bbcode-modal") as HTMLDivElement;
const bbcodeLinkTextInput = document.getElementById(
  "bbcode-link-text",
) as HTMLInputElement;
const bbcodeLinkInput = document.getElementById(
  "bbcode-link",
) as HTMLInputElement;
const bbcodeLinkStatus = document.getElementById(
  "bbcode-link-status",
) as HTMLDivElement;
const bbcodeText = document.getElementById(
  "bbcode-text",
) as HTMLTextAreaElement;
const bbcodeCopyButton = document.getElementById(
  "bbcode-copy",
) as HTMLButtonElement;
const bbcodeCloseButton = document.getElementById(
  "bbcode-close",
) as HTMLButtonElement;
const bbcodeCopied = document.getElementById(
  "bbcode-copied",
) as HTMLSpanElement;
const runBinBtn = document.getElementById("run-bin") as HTMLButtonElement;
const resetBtn = document.getElementById("reset") as HTMLButtonElement;
const themeBtn = document.getElementById("theme") as HTMLButtonElement;
const filenameInput = document.getElementById("filename") as HTMLInputElement;
const mainSelect = document.getElementById("main-file") as HTMLSelectElement;
const tabsEl = document.getElementById("tabs") as HTMLDivElement;
const projectButton = document.getElementById(
  "project-button",
) as HTMLButtonElement;
const projectNameElement = document.getElementById(
  "project-name",
) as HTMLSpanElement;
const projectMenu = document.getElementById("project-menu") as HTMLDivElement;
const projectDownloadButton = document.getElementById(
  "project-download",
) as HTMLButtonElement;
const projectInput = document.getElementById(
  "project-input",
) as HTMLInputElement;
const storageErrorElement = document.getElementById(
  "storage-error",
) as HTMLDivElement;
const promptModal = document.getElementById("prompt-modal") as HTMLDivElement;
const promptForm = document.getElementById("prompt-form") as HTMLFormElement;
const promptMessage = document.getElementById(
  "prompt-message",
) as HTMLLabelElement;
const promptInput = document.getElementById("prompt-input") as HTMLInputElement;
const promptErrorElement = document.getElementById(
  "prompt-error",
) as HTMLDivElement;
const promptCancel = document.getElementById(
  "prompt-cancel",
) as HTMLButtonElement;

function asmName(): string {
  return filenameInput.value.trim() || DEFAULT_FILENAME;
}

// Snapshot the live editor (text, caret, scroll) into the active tab.
function captureView() {
  const t = tabs[active];
  if (!t) return;
  t.source = source.value;
  t.selectionStart = source.selectionStart;
  t.selectionEnd = source.selectionEnd;
  t.scrollTop = source.scrollTop;
  t.scrollLeft = source.scrollLeft;
}

// Load a tab into the editor and restore its caret + scroll position.
// Setting `value` parks the caret at the end and a later `focus()` would
// scroll there, so the selection is set explicitly and the scroll offsets
// are applied last.
function showTab(t: Tab) {
  source.value = t.source;
  filenameInput.value = t.filename;
  lastGoodName = t.filename;
  const len = source.value.length;
  const start = Math.min(t.selectionStart ?? 0, len);
  const end = Math.min(t.selectionEnd ?? start, len);
  source.setSelectionRange(start, end);
  source.focus({ preventScroll: true });
  source.scrollTop = t.scrollTop ?? 0;
  source.scrollLeft = t.scrollLeft ?? 0;
}

function outputName(format: OutputFormat): string {
  const n = main === null ? asmName() : tabs[main].filename;
  const base = n.replace(/\.[^.]*$/, "") || n;
  return `${base}.${format}`;
}

// Ported from rk86-js-v2-svelte/src/lib/core/rk86_check_sum.ts.
// Two-byte (big-endian) checksum used in Radio-86RK tape files.
function rk86CheckSum(v: number[] | Uint8Array): number {
  let sum = 0;
  let j = 0;
  while (j < v.length - 1) {
    const c = v[j];
    sum = (sum + c + (c << 8)) & 0xffff;
    j += 1;
  }
  const sum_h = sum & 0xff00;
  const sum_l = sum & 0xff;
  sum = sum_h | ((sum_l + v[j]) & 0xff);
  return sum;
}

// Produce the output file covering min(start)..max(end) of the sections.
// Gaps between sections are zero-filled; origin is encoded in the header so
// an `org 3000h` program doesn't carry 3000h leading zero bytes.
//   bin        -> raw payload (tight, no leading zero fill)
//   rk, rkr    -> [start_hi, start_lo, end_hi, end_lo] + payload + [E6, cs_hi, cs_lo]
//   rks        -> [start_lo, start_hi, end_lo, end_hi] + payload + [cs_lo, cs_hi]
//   pki, gam   -> leading E6 sync byte + the rk layout
function buildOutputFile(
  sections: Section[],
  format: OutputFormat,
): Uint8Array {
  if (sections.length === 0) return new Uint8Array(0);
  const start = sections.reduce((m, s) => Math.min(m, s.start), Infinity);
  const end = sections.reduce((m, s) => Math.max(m, s.end), 0);
  const size = end - start + 1;
  const payload = new Uint8Array(size);
  for (const s of sections) payload.set(s.data, s.start - start);
  if (format === "bin") return payload;
  const checksum = rk86CheckSum(payload);
  if (format === "rks") {
    const out = new Uint8Array(4 + size + 2);
    const view = new DataView(out.buffer);
    view.setUint16(0, start, true);
    view.setUint16(2, end, true);
    out.set(payload, 4);
    view.setUint16(4 + size, checksum, true);
    return out;
  }
  const hasSync = format === "pki" || format === "gam";
  const headerLen = hasSync ? 5 : 4;
  const out = new Uint8Array(headerLen + size + 3);
  let o = 0;
  if (hasSync) out[o++] = 0xe6;
  out[o++] = (start >> 8) & 0xff;
  out[o++] = start & 0xff;
  out[o++] = (end >> 8) & 0xff;
  out[o++] = end & 0xff;
  out.set(payload, o);
  o += size;
  out[o++] = 0xe6;
  out[o++] = (checksum >> 8) & 0xff;
  out[o++] = checksum & 0xff;
  return out;
}

const LINE_HEIGHT = 20;
const PAD_TOP = 8;

for (const ex of EXAMPLES) {
  const opt = document.createElement("option");
  opt.value = ex.name;
  opt.textContent = ex.name;
  select.appendChild(opt);
}

select.addEventListener("change", async () => {
  const ex = EXAMPLES.find((e) => e.name === select.value);
  select.value = "";
  if (!ex) return;
  const exSource = await ex.source;
  captureView();
  const uniqueName = uniqueFilename(ex.filename, null);
  tabs.push({ filename: uniqueName, source: exSource });
  active = tabs.length - 1;
  showTab(tabs[active]);
  saveTabs();
  renderTabs();
  onChange();
});

function uniqueFilename(base: string, exclude: number | null = active): string {
  if (!tabs.some((t, i) => i !== exclude && t.filename === base)) return base;
  const m = base.match(/^(.*?)(\.[^.]*)?$/);
  const stem = m ? m[1] : base;
  const ext = m && m[2] ? m[2] : "";
  let n = 2;
  while (
    tabs.some((t, i) => i !== exclude && t.filename === `${stem}-${n}${ext}`)
  )
    n++;
  return `${stem}-${n}${ext}`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, "0");
}

function hex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, "0");
}

function formatDump(
  display: string,
  baseAddr: number,
  bytes: number[],
  perRow: number,
): string {
  const lines: string[] = [];
  const trimmed = display.replace(/^\s+/, "");
  if (trimmed) lines.push(trimmed);
  if (lines.length) lines.push("");
  for (let i = 0; i < bytes.length; i += perRow) {
    const chunk = bytes.slice(i, i + perRow);
    lines.push(`${hex4(baseAddr + i)}: ${chunk.map(hex2).join(" ")}`);
  }
  return lines.join("\n");
}

function fmtGutterGroup(rs: LineInfo[] | undefined): string {
  if (!rs || rs.length === 0) return "";
  const first = rs[0];
  if (!first.prefix) return "";
  if (first.prefix.startsWith("=")) {
    return `<span class="equ">${esc(first.prefix)}</span>`;
  }
  const m = first.prefix.match(/^([0-9A-F]{4}):/);
  if (!m) return esc(first.prefix);
  const addr = m[1];
  const allBytes = rs.flatMap((r) => r.bytes);
  if (allBytes.length === 0) {
    return `<span class="addr">${addr}:</span>`;
  }
  const head = allBytes.slice(0, 4).map(hex2).join(" ");
  if (allBytes.length <= 4) {
    return `<span class="addr">${addr}:</span> <span class="bytes">${head}</span>`;
  }
  const baseAddr = first.addr ?? parseInt(addr, 16);
  const dump = formatDump(first.display, baseAddr, allBytes, 8);
  return (
    `<span class="addr">${addr}:</span> <span class="bytes">${head}</span>` +
    `<span class="more" data-dump="${esc(dump)}">…</span>`
  );
}

function openModal(text: string) {
  modalContent.textContent = text;
  modal.hidden = false;
}

function closeModal() {
  modal.hidden = true;
}

let confirmResolver: ((ok: boolean) => void) | null = null;

function askConfirm(message: string): Promise<boolean> {
  confirmMessage.textContent = message;
  confirmModal.hidden = false;
  confirmOk.focus();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function closeConfirm(result: boolean) {
  confirmModal.hidden = true;
  const r = confirmResolver;
  confirmResolver = null;
  if (r) r(result);
}

confirmOk.addEventListener("click", () => closeConfirm(true));
confirmCancel.addEventListener("click", () => closeConfirm(false));
confirmModal.addEventListener("click", (e) => {
  if (e.target === confirmModal) closeConfirm(false);
});

gutter.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!t.classList.contains("more")) return;
  const dump = t.getAttribute("data-dump");
  if (dump !== null) openModal(dump);
});

modal.addEventListener("click", (e) => {
  if (e.target === modal) closeModal();
});

let promptResolver: ((value: string | null) => void) | null = null;
let promptValidate: (value: string) => string | null = () => null;

// In-page replacement for window.prompt(). `validate` returns an error
// message to keep the dialog open, or null to accept the value.
function askPrompt(
  message: string,
  value: string,
  validate: (value: string) => string | null,
): Promise<string | null> {
  promptMessage.textContent = message;
  promptInput.value = value;
  promptErrorElement.textContent = "";
  promptValidate = validate;
  promptModal.hidden = false;
  promptInput.focus();
  promptInput.select();
  return new Promise((resolve) => {
    promptResolver = resolve;
  });
}

function closePrompt(value: string | null) {
  promptModal.hidden = true;
  const r = promptResolver;
  promptResolver = null;
  if (r) r(value);
}

promptForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const err = promptValidate(promptInput.value);
  if (err) {
    promptErrorElement.textContent = err;
    return;
  }
  closePrompt(promptInput.value.trim());
});
promptInput.addEventListener("input", () => {
  promptErrorElement.textContent = "";
});
promptCancel.addEventListener("click", () => closePrompt(null));
promptModal.addEventListener("click", (e) => {
  if (e.target === promptModal) closePrompt(null);
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!modal.hidden) closeModal();
    else if (!promptModal.hidden) closePrompt(null);
    else if (!confirmModal.hidden) closeConfirm(false);
  }
  if (e.key === "Enter" && !confirmModal.hidden) {
    e.preventDefault();
    closeConfirm(true);
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
    if (runBinBtn.disabled) return;
    e.preventDefault();
    runBinBtn.click();
  }
});

function renderGutter(info: LineInfo[], totalLines: number) {
  const groups = new Map<number, LineInfo[]>();
  for (const r of info) {
    const arr = groups.get(r.orig);
    if (arr) arr.push(r);
    else groups.set(r.orig, [r]);
  }
  const width = String(Math.max(totalLines, 1)).length;
  const out: string[] = [];
  for (let i = 1; i <= totalLines; i++) {
    const num = String(i).padStart(width, " ");
    const body = fmtGutterGroup(groups.get(i));
    out.push(`<span class="lineno">${num}</span>` + (body ? body : ""));
  }
  gutter.innerHTML = out.join("\n");
}

function renderHighlight(errLine: number | null) {
  highlight.innerHTML = "";
  if (errLine === null) return;
  const div = document.createElement("div");
  div.className = "err-line";
  div.style.position = "absolute";
  div.style.left = "0";
  div.style.right = "0";
  div.style.top = `${PAD_TOP + (errLine - 1) * LINE_HEIGHT}px`;
  div.style.height = `${LINE_HEIGHT}px`;
  highlight.appendChild(div);
}

const MNEMONICS = new Set([
  "mov",
  "mvi",
  "lxi",
  "lda",
  "sta",
  "lhld",
  "shld",
  "ldax",
  "stax",
  "xchg",
  "push",
  "pop",
  "xthl",
  "sphl",
  "add",
  "adc",
  "sub",
  "sbb",
  "ana",
  "ora",
  "xra",
  "cmp",
  "adi",
  "aci",
  "sui",
  "sbi",
  "ani",
  "ori",
  "xri",
  "cpi",
  "inr",
  "dcr",
  "inx",
  "dcx",
  "dad",
  "daa",
  "rlc",
  "rrc",
  "ral",
  "rar",
  "cma",
  "cmc",
  "stc",
  "jmp",
  "jnz",
  "jz",
  "jnc",
  "jc",
  "jpo",
  "jpe",
  "jp",
  "jm",
  "pchl",
  "call",
  "cnz",
  "cz",
  "cnc",
  "cc",
  "cpo",
  "cpe",
  "cp",
  "cm",
  "ret",
  "rnz",
  "rz",
  "rnc",
  "rc",
  "rpo",
  "rpe",
  "rp",
  "rm",
  "rst",
  "ei",
  "di",
  "nop",
  "hlt",
  "in",
  "out",
]);
const REGISTERS = new Set([
  "a",
  "b",
  "c",
  "d",
  "e",
  "h",
  "l",
  "m",
  "sp",
  "psw",
]);
const DIRECTIVES = new Set([
  "org",
  "equ",
  "db",
  "dw",
  "ds",
  "align",
  "end",
  "section",
  "include",
  "if",
  "else",
  "endif",
  "proc",
  "endp",
  "return",
  "low",
  "high",
]);

function highlightLine(line: string): string {
  let out = "";
  let i = 0;
  let firstTok = true;
  const n = line.length;
  while (i < n) {
    const c = line[i];
    if (c === " " || c === "\t") {
      let j = i;
      while (j < n && (line[j] === " " || line[j] === "\t")) j++;
      out += esc(line.slice(i, j));
      i = j;
      continue;
    }
    if (c === ";") {
      out += `<span class="tok-comment">${esc(line.slice(i))}</span>`;
      return out;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) {
        if (line[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (line[j] === c) {
          j++;
          break;
        }
        j++;
      }
      out += `<span class="tok-string">${esc(line.slice(i, j))}</span>`;
      i = j;
      firstTok = false;
      continue;
    }
    if ((c === "$" || c === ".") && !/[A-Za-z0-9_]/.test(line[i + 1] ?? "")) {
      out += `<span class="tok-number">${c}</span>`;
      i++;
      firstTok = false;
      continue;
    }
    if (c >= "0" && c <= "9") {
      const nm =
        /^(?:0[xX][0-9a-fA-F]+|[0-9][0-9a-fA-F]*[hH]|[01]+[bB]|[0-9]+)/.exec(
          line.slice(i),
        );
      if (nm) {
        out += `<span class="tok-number">${esc(nm[0])}</span>`;
        i += nm[0].length;
        firstTok = false;
        continue;
      }
    }
    const hash =
      firstTok &&
      /^#\s*(?:define|undef|ifdef|ifndef|else|endif)\b/i.exec(line.slice(i));
    if (hash) {
      out += `<span class="tok-directive">${esc(hash[0])}</span>`;
      i += hash[0].length;
      firstTok = false;
      continue;
    }
    const idm = /^[@.]?[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(i));
    if (idm) {
      const word = idm[0];
      const after = i + word.length;
      const lower = word.toLowerCase();
      const stripped = lower.replace(/^[.@]/, "");
      if (line[after] === ":") {
        out += `<span class="tok-label">${esc(word + ":")}</span>`;
        i = after + 1;
        firstTok = false;
        continue;
      }
      let cls: string;
      if (word.startsWith(".") && DIRECTIVES.has(stripped))
        cls = "tok-directive";
      else if (MNEMONICS.has(lower)) cls = "tok-mnemonic";
      else if (firstTok && DIRECTIVES.has(stripped)) cls = "tok-directive";
      else if (DIRECTIVES.has(stripped)) cls = "tok-directive";
      else if (REGISTERS.has(lower)) cls = "tok-register";
      else if (word.startsWith("@") || word.startsWith(".")) cls = "tok-label";
      else if (firstTok) cls = "tok-label";
      else cls = "tok-ident";
      out += `<span class="${cls}">${esc(word)}</span>`;
      i += word.length;
      firstTok = false;
      continue;
    }
    const pm = /^[<>=!&|^~+\-*/%(),:\[\]\\]/.exec(line.slice(i));
    if (pm) {
      out += `<span class="tok-punct">${esc(pm[0])}</span>`;
      i += pm[0].length;
      firstTok = false;
      continue;
    }
    out += esc(c);
    i++;
    firstTok = false;
  }
  return out;
}

function renderHighlightText(src: string) {
  const lines = src.split("\n");
  hlText.innerHTML = lines.map(highlightLine).join("\n");
}

let errLine: number | null = null;
let lastSections: Section[] | null = null;

function compile() {
  captureView();
  const src = source.value;
  const file = asmName();
  const liveTabs = tabs.map((tab, i) =>
    i === active ? { filename: file, source: src } : tab,
  );
  const entry = liveTabs[main ?? active];
  const opts = tabIncludeOptions(liveTabs, entry.filename);
  const totalLines = src.length === 0 ? 1 : src.split("\n").length;
  renderHighlightText(src);
  try {
    const info = lineInfo(entry.source, opts);
    lastSections = asm(entry.source, opts);
    renderGutter(
      info.filter((row) => row.file === file),
      totalLines,
    );
    errLine = null;
    renderHighlight(null);
    errorEl.classList.remove("visible");
    errorEl.textContent = "";
    runBinBtn.disabled = lastSections.length === 0;
    loadEmuBtn.disabled = lastSections.length === 0;
  } catch (e) {
    lastSections = null;
    runBinBtn.disabled = true;
    loadEmuBtn.disabled = true;
    if (e instanceof AsmError) {
      errLine = (e.file ?? entry.filename) === file ? e.line : null;
      errorEl.classList.add("visible");
      errorEl.textContent = `${e.file ?? entry.filename}:${e.line}: ${e.message}`;
    } else {
      errLine = null;
      errorEl.classList.add("visible");
      errorEl.textContent = (e as Error).message;
    }
    renderGutter([], totalLines);
    renderHighlight(errLine);
  }
}

function workspace(): Workspace {
  return { tabs, active, main };
}

function showStorageError(message: string | null) {
  storageErrorElement.textContent = message ?? "";
  storageErrorElement.classList.toggle("visible", message !== null);
}

function saveTabs() {
  try {
    saveWorkspace(localStorage, currentProject, workspace());
    showStorageError(null);
  } catch (e) {
    showStorageError(
      `Could not save your files in the browser: ${(e as Error).message}. ` +
        "Recent changes may be lost on reload; save the project to a file.",
    );
  }
}

function save() {
  captureView();
  saveTabs();
}

mainSelect.addEventListener("change", () => {
  main = mainSelect.value === "" ? null : Number(mainSelect.value);
  save();
  compile();
});

function renderTabs() {
  mainSelect.replaceChildren(new Option("active tab", ""));
  tabs.forEach((tab, i) => {
    mainSelect.add(new Option(tab.filename || "(untitled)", String(i)));
  });
  mainSelect.value = main === null ? "" : String(main);
  tabsEl.innerHTML = "";
  tabs.forEach((t, i) => {
    const el = document.createElement("div");
    const live = i === active ? source.value : t.source;
    const matches = tabMatchesExample({ filename: t.filename, source: live });
    el.className =
      "tab" +
      (i === active ? " active" : "") +
      (matches ? " example" : " modified");
    el.title = t.filename;
    const name = document.createElement("span");
    name.textContent = t.filename || "(untitled)";
    el.appendChild(name);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "close";
    close.textContent = "\u00d7";
    close.title = "close tab";
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(i);
    });
    el.appendChild(close);
    el.addEventListener("click", () => switchTab(i));
    tabsEl.appendChild(el);
  });
  const add = document.createElement("button");
  add.type = "button";
  add.className = "tab-add";
  add.textContent = "+";
  add.title = "new tab";
  add.addEventListener("click", () => newTab());
  tabsEl.appendChild(add);
}

function nextUntitled(): string {
  let n = 1;
  while (tabs.some((t) => t.filename === `untitled-${n}.asm`)) n++;
  return `untitled-${n}.asm`;
}

function switchTab(i: number) {
  if (i === active || i < 0 || i >= tabs.length) return;
  captureView();
  active = i;
  showTab(tabs[active]);
  saveTabs();
  renderTabs();
  compile();
  syncScroll();
}

function newTab() {
  captureView();
  tabs.push({ filename: nextUntitled(), source: "" });
  active = tabs.length - 1;
  showTab(tabs[active]);
  saveTabs();
  renderTabs();
  compile();
  syncScroll();
}

async function closeTab(i: number) {
  const current = i === active ? source.value : tabs[i].source;
  const matchesExample = tabMatchesExample({
    filename: tabs[i].filename,
    source: current,
  });
  if (current.trim().length > 0 && !matchesExample) {
    const ok = await askConfirm(
      `Close "${tabs[i].filename}"? Its content will be lost.`,
    );
    if (!ok) return;
  }
  if (i !== active) captureView();
  if (main === i) main = null;
  else if (main !== null && main > i) main--;
  if (tabs.length === 1) {
    tabs[0] = { filename: DEFAULT_FILENAME, source: "" };
    active = 0;
  } else {
    tabs.splice(i, 1);
    if (active > i) active--;
    else if (active === i && active >= tabs.length) active = tabs.length - 1;
  }
  showTab(tabs[active]);
  saveTabs();
  renderTabs();
  compile();
  syncScroll();
}

let lastGoodName = "";
filenameInput.addEventListener("focus", () => {
  lastGoodName = filenameInput.value;
});
filenameInput.addEventListener("input", () => {
  tabs[active].filename = filenameInput.value;
  saveTabs();
  renderTabs();
  compile();
});
filenameInput.addEventListener("change", () => {
  const val = filenameInput.value.trim();
  const dup = tabs.findIndex((t, i) => i !== active && t.filename === val);
  if (!val || dup !== -1) {
    if (dup !== -1) alert(`A tab named "${val}" already exists.`);
    filenameInput.value = lastGoodName;
    tabs[active].filename = lastGoodName;
  } else {
    filenameInput.value = val;
    tabs[active].filename = val;
    lastGoodName = val;
  }
  saveTabs();
  renderTabs();
  compile();
});

function syncScroll() {
  const dx = -source.scrollLeft;
  const dy = -source.scrollTop;
  gutter.style.transform = `translateY(${dy}px)`;
  hlText.style.transform = `translate(${dx}px, ${dy}px)`;
  highlight.style.transform = `translateY(${dy}px)`;
}

function onChange() {
  save();
  compile();
  syncScroll();
  renderTabs();
}

source.addEventListener("input", onChange);
source.addEventListener("keydown", (e) => {
  if (
    e.key !== "Tab" ||
    e.shiftKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.isComposing
  ) {
    return;
  }

  e.preventDefault();
  // Native insertion preserves undo history and fires the input event.
  if (!document.execCommand("insertText", false, "\t")) {
    source.setRangeText(
      "\t",
      source.selectionStart,
      source.selectionEnd,
      "end",
    );
    onChange();
  }
});
source.addEventListener("scroll", syncScroll);
window.addEventListener("resize", syncScroll);

function downloadBlob(data: BlobPart, name: string, type: string) {
  const blob = new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function findOverlap(sections: Section[]): [Section, Section] | null {
  const sorted = [...sections].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start <= sorted[i - 1].end) return [sorted[i - 1], sorted[i]];
  }
  return null;
}

function buildOutput(format: OutputFormat): Uint8Array | null {
  if (!lastSections || lastSections.length === 0) return null;
  const overlap = findOverlap(lastSections);
  if (overlap) {
    const [a, b] = overlap;
    alert(
      `sections overlap: ${hex4(a.start)}-${hex4(a.end)} and ${hex4(b.start)}-${hex4(b.end)}`,
    );
    return null;
  }
  return buildOutputFile(lastSections, format);
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

// Save the main file (pinned main or active tab) plus every tab reachable
// through its include chain, each as a separate download.
function downloadSources() {
  captureView();
  const file = asmName();
  const liveTabs = tabs.map((tab, i) =>
    i === active ? { filename: file, source: source.value } : tab,
  );
  const entry = liveTabs[main ?? active];
  for (const tab of includeClosure(liveTabs, entry.filename)) {
    downloadBlob(tab.source, tab.filename, "text/plain");
  }
}

function hasAssembly(): boolean {
  return !!lastSections && lastSections.length > 0;
}

function downloadAs(fmt: OutputFormat) {
  if (fmt === "asm") {
    downloadSources();
    return;
  }
  const data = buildOutput(fmt);
  if (!data) return;
  downloadBlob(data, outputName(fmt), "application/octet-stream");
}

// Keyboard navigation shared by the toolbar's drop-down menus.
function menuKeydown(
  e: KeyboardEvent,
  menu: HTMLElement,
  close: (refocus: boolean) => void,
) {
  const items = [
    ...menu.querySelectorAll<HTMLButtonElement>(".menu-item"),
  ].filter((b) => !b.disabled);
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  let next: number | null = null;
  if (e.key === "ArrowDown") next = (i + 1) % items.length;
  else if (e.key === "ArrowUp") next = (i - 1 + items.length) % items.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = items.length - 1;
  else if (e.key === "Escape" || e.key === "Tab") {
    if (e.key === "Escape") e.preventDefault();
    e.stopPropagation();
    close(e.key === "Escape");
    return;
  }
  if (next !== null) {
    e.preventDefault();
    items[next]?.focus();
  }
}

// The download format is picked from a menu that opens on the button, so
// the toolbar has no permanent format selector. The assembled formats are
// disabled until the source assembles.
function openDownloadMenu() {
  downloadMenu.replaceChildren();
  const assembled = hasAssembly();
  for (const { format, label } of DOWNLOAD_FORMATS) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.className = "menu-item";
    b.textContent = label;
    b.disabled = format !== "asm" && !assembled;
    if (b.disabled) b.title = "Fix the assembly errors first";
    b.addEventListener("click", () => {
      closeDownloadMenu();
      downloadAs(format);
    });
    downloadMenu.appendChild(b);
  }
  downloadMenu.hidden = false;
  downloadBtn.setAttribute("aria-expanded", "true");
  downloadMenu.querySelector<HTMLButtonElement>(".menu-item")?.focus();
}

function closeDownloadMenu(refocus = false) {
  if (downloadMenu.hidden) return;
  downloadMenu.hidden = true;
  downloadBtn.setAttribute("aria-expanded", "false");
  if (refocus) downloadBtn.focus();
}

downloadBtn.addEventListener("click", () => {
  if (downloadMenu.hidden) openDownloadMenu();
  else closeDownloadMenu();
});
downloadBtn.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && downloadMenu.hidden) {
    e.preventDefault();
    openDownloadMenu();
  }
});
downloadMenu.addEventListener("keydown", (e) =>
  menuKeydown(e, downloadMenu, closeDownloadMenu),
);
document.addEventListener("pointerdown", (e) => {
  const t = e.target as Node;
  if (!downloadMenu.contains(t) && !downloadBtn.contains(t))
    closeDownloadMenu();
});

// --- BBCode ------------------------------------------------------------------
//
// A forum post: a link that runs the assembled program at rk86.ru, titled
// with the main file's name, followed by the source in [code] blocks (the
// main file and everything it includes).

// The open share dialog: its run link (null when there is none) and the
// source blocks. The post is rebuilt from these as the link text is edited.
let shareLink: string | null = null;
let shareCode = "";

function renderSharePost() {
  bbcodeText.value = bbcodePost(
    shareLink,
    bbcodeLinkTextInput.value,
    shareCode,
  );
  bbcodeCopied.textContent = "";
}

function openBbcode() {
  captureView();
  const file = asmName();
  const liveTabs = tabs.map((tab, i) =>
    i === active ? { filename: file, source: source.value } : tab,
  );
  const entry = liveTabs[main ?? active];
  const code = bbcodeSources(includeClosure(liveTabs, entry.filename));
  let link: string | null = null;
  let status: string;
  let error = true;
  const overlap = hasAssembly() ? findOverlap(lastSections!) : null;
  if (!hasAssembly()) {
    status = "No run link: the source does not assemble.";
  } else if (overlap) {
    const [a, b] = overlap;
    status = `No run link: sections overlap (${hex4(a.start)}-${hex4(a.end)} and ${hex4(b.start)}-${hex4(b.end)}).`;
  } else {
    const candidate = runLink(
      buildOutputFile(lastSections!, "rk"),
      outputName("rk"),
    );
    if (candidate.length > MAX_RUN_LINK_LENGTH) {
      status =
        `No run link: the program is too big. The link would be ` +
        `${candidate.length} characters, and rk86.ru accepts at most ` +
        `${MAX_RUN_LINK_LENGTH}. Only the source is copied.`;
    } else {
      link = candidate;
      error = false;
      status = `${link.length} of ${MAX_RUN_LINK_LENGTH} characters.`;
    }
  }
  bbcodeLinkInput.value = link ?? "";
  bbcodeLinkInput.placeholder = link ? "" : "no run link";
  bbcodeLinkStatus.textContent = status;
  bbcodeLinkStatus.classList.toggle("error", error);
  shareLink = link;
  shareCode = code;
  bbcodeLinkTextInput.value = `Запустить ${entry.filename}`;
  bbcodeLinkTextInput.disabled = !link;
  renderSharePost();
  bbcodeText.scrollTop = 0;
  bbcodeModal.hidden = false;
  bbcodeCopyButton.focus();
}

function closeBbcode() {
  bbcodeModal.hidden = true;
  bbcodeButton.focus();
}

bbcodeButton.addEventListener("click", openBbcode);
bbcodeLinkTextInput.addEventListener("input", renderSharePost);
bbcodeCloseButton.addEventListener("click", closeBbcode);
bbcodeModal.addEventListener("click", (e) => {
  if (e.target === bbcodeModal) closeBbcode();
});
bbcodeModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeBbcode();
  }
});
bbcodeCopyButton.addEventListener("click", async () => {
  const post = bbcodeText.value;
  try {
    await navigator.clipboard.writeText(post);
    bbcodeCopied.textContent = bbcodeLinkInput.value
      ? "Copied the link and the source."
      : "Copied the source.";
  } catch {
    bbcodeCopied.textContent = "Copy failed: select the text and copy it.";
  }
});

// The emulator's autoload handlers expect the .rk tape envelope, so
// Run always produces .rk regardless of the download format.
//
// Two delivery paths:
//
// 1. Same-origin embed (e.g. the rk86-js-v2-svelte mirror at /asm/):
//    we stash the .rk data-URL in localStorage under
//    `asm8-handoff:<uuid>` and open the emulator with `?handoff=<uuid>`.
//    The emulator's boot.ts reads and deletes the key one-shot. This
//    avoids Chrome's ~2 MB URL-length cap (HTTP 431) for large
//    programs.
//
// 2. Cross-origin (standalone asm8 playground targeting rk86.ru):
//    we fall back to `?run=<dataUrl>`. Works up to the browser's URL
//    length limit.
//
// The target emulator URL defaults to rk86.ru; a same-origin embed
// can override it via `window.asm8EmulatorUrl = "../"` in index.html
// (before the playground.js <script type="module"> tag).
const EMULATOR_URL_DEFAULT = "https://rk86.ru/";
const EMULATOR_URL = window.asm8EmulatorUrl ?? EMULATOR_URL_DEFAULT;

const inlineEmulator = window.asm8InlineEmulator;
const destination = document.getElementById(
  "emulator-destination",
) as HTMLSelectElement;
const inlinePanel = document.getElementById("inline-emulator")!;
const inlineMount = document.getElementById("inline-emulator-mount")!;
const inlineStatus = document.getElementById("inline-emulator-status")!;
const inlineControlsPanel = document.getElementById(
  "inline-emulator-controls",
)!;
const inlinePause = document.getElementById(
  "inline-emulator-pause",
) as HTMLButtonElement;
const inlineRestart = document.getElementById(
  "inline-emulator-restart",
) as HTMLButtonElement;
const inlineReset = document.getElementById(
  "inline-emulator-reset",
) as HTMLButtonElement;
let inlineControls: InlineEmulatorControls | undefined;
let inlineRequest = 0;

if (inlineEmulator) {
  makePanelDraggable(
    inlinePanel,
    document.getElementById("inline-emulator-handle")!,
  );
  destination.hidden = false;
  document.getElementById("emulator-destination-label")!.hidden = false;
  try {
    if (localStorage.getItem(EMULATOR_DESTINATION_KEY) === "inline") {
      destination.value = "inline";
    }
  } catch {}
  destination.addEventListener("change", () => {
    inlinePanel.hidden = destination.value !== "inline" || inlineRequest === 0;
    try {
      localStorage.setItem(EMULATOR_DESTINATION_KEY, destination.value);
    } catch {}
  });
  inlinePause.addEventListener("click", () => {
    if (!inlineControls) return;
    inlineControls.setPaused(!inlineControls.paused);
    updateInlineControls();
  });
  inlineRestart.addEventListener("click", () => {
    const controls = inlineControls;
    if (controls) void runInlineOperation(() => controls.restartProgram());
  });
  inlineReset.addEventListener("click", () => {
    inlineControls?.reset();
    updateInlineControls();
  });
}

function updateInlineControls(busy = false) {
  inlineControlsPanel.hidden = !inlineControls;
  inlinePause.textContent = inlineControls?.paused ? "Start" : "Stop";
  const disabled = busy || !inlineControls;
  inlinePause.disabled =
    inlineRestart.disabled =
    inlineReset.disabled =
      disabled;
}

async function runInlineOperation(
  operation: () => Promise<InlineEmulatorControls | void>,
  status = "",
) {
  const request = ++inlineRequest;
  updateInlineControls(true);
  inlineStatus.textContent = status;
  try {
    const controls = await operation();
    if (request === inlineRequest) {
      if (controls) inlineControls = controls;
      inlineStatus.textContent = "";
    }
  } catch (error) {
    if (request === inlineRequest) {
      const message = error instanceof Error ? error.message : String(error);
      inlineStatus.textContent = `Inline emulator: ${message}`;
    }
  } finally {
    if (request === inlineRequest) updateInlineControls();
  }
}

const HANDOFF_PREFIX = "asm8-handoff:";
const HANDOFF_TTL_MS = 60 * 60 * 1000;

function sweepStaleHandoffs() {
  try {
    const now = Date.now();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(HANDOFF_PREFIX)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const { ts } = JSON.parse(raw) as { ts?: number };
        if (!ts || now - ts > HANDOFF_TTL_MS) localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {}
}

function newHandoffId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

// Hand the assembled .rk off to the emulator. `mode` selects what the
// emulator does on arrival: "run" boots it, "load" only loads it into
// memory. For same-origin embeds the data-URL is stashed in
// localStorage (see sweepStaleHandoffs) and the mode is carried as the
// query param name (?handoff= / ?loadoff=); cross-origin passes the
// data-URL directly as ?run= / ?load=.
function sendToEmulator(mode: EmulatorMode) {
  const rk = buildOutput("rk");
  if (!rk) return;
  const filename = outputName("rk");
  if (inlineEmulator && destination.value === "inline") {
    inlinePanel.hidden = false;
    void runInlineOperation(
      () => inlineEmulator(inlineMount, { bytes: rk, filename, mode }),
      inlineMount.firstElementChild ? "" : "Starting emulator…",
    );
    return;
  }
  const target = new URL(EMULATOR_URL, location.href);
  const dataUrl = `data:;name=${filename};base64,${toBase64(rk)}`;

  if (target.origin === location.origin) {
    sweepStaleHandoffs();
    const id = newHandoffId();
    try {
      localStorage.setItem(
        HANDOFF_PREFIX + id,
        JSON.stringify({ ts: Date.now(), url: dataUrl }),
      );
    } catch (e) {
      alert(
        `localStorage unavailable, cannot hand off to emulator: ${(e as Error).message}`,
      );
      return;
    }
    target.searchParams.set(mode === "run" ? "handoff" : "loadoff", id);
  } else {
    target.searchParams.set(mode, dataUrl);
  }
  window.open(target.toString(), "_blank", "noopener");
}

runBinBtn.addEventListener("click", () => sendToEmulator("run"));
loadEmuBtn.addEventListener("click", () => sendToEmulator("load"));

// Upload a local .asm from disk into a new tab.
uploadBtn.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", async () => {
  const f = fileInput.files?.[0];
  if (!f) return;
  const text = await f.text();
  const uniqueName = uniqueFilename(f.name);
  captureView();
  tabs.push({ filename: uniqueName, source: text });
  active = tabs.length - 1;
  showTab(tabs[active]);
  fileInput.value = "";
  saveTabs();
  renderTabs();
  onChange();
});

resetBtn.addEventListener("click", async () => {
  const def = EXAMPLES.find((e) => e.name === "aloha");
  if (!def) return;
  const ok = await askConfirm(
    `Reset the current tab to the starter program (${def.filename})? This replaces its content.`,
  );
  if (!ok) return;
  const defSource = await def.source;
  const uniqueName = uniqueFilename(def.filename);
  tabs[active] = { filename: uniqueName, source: defSource };
  showTab(tabs[active]);
  saveTabs();
  renderTabs();
  onChange();
});

const buildTimeEl = document.getElementById("build-time");
if (buildTimeEl && BUILD_TIME) buildTimeEl.textContent = BUILD_TIME;

themeBtn.addEventListener("click", () => {
  const next = currentTheme() === "light" ? "dark" : "light";
  applyTheme(next);
  saveTheme(next);
});

applyTheme(currentTheme());

async function loadTabsFromStorage(): Promise<void> {
  currentProject = currentProjectId(localStorage);
  if (currentProject !== null) {
    const ws = loadProjectWorkspace(
      localStorage,
      currentProject,
      DEFAULT_FILENAME,
    );
    if (ws) {
      ({ tabs, active, main } = ws);
      return;
    }
    // The project's files are unreadable: fall back to "Without project".
    currentProject = null;
  }
  const ws = loadLegacyWorkspace(localStorage, DEFAULT_FILENAME);
  if (ws) {
    ({ tabs, active, main } = ws);
    return;
  }
  let src = "";
  let name = "";
  try {
    src = localStorage.getItem(STORAGE_KEY) ?? "";
    name = localStorage.getItem(FILENAME_KEY) ?? "";
  } catch {}
  if (!src) src = (await EXAMPLES[0]?.source) ?? "";
  if (!name) name = EXAMPLES[0]?.filename ?? DEFAULT_FILENAME;
  tabs = [{ filename: name, source: src }];
  active = 0;
  saveTabs();
}

// --- Projects ----------------------------------------------------------------
//
// The toolbar shows the open project's name as a button, sized to the name
// alone. It opens a menu with "Without project" (the original storage), the
// saved projects and the project actions. The download button next to it saves
// the open files to a .json file.

function currentProjectName(): string {
  if (currentProject === null) return NO_PROJECT_NAME;
  return (
    listProjects(localStorage).find((p) => p.id === currentProject)?.name ??
    NO_PROJECT_NAME
  );
}

function renderProjects() {
  const name = currentProjectName();
  projectNameElement.textContent = name;
  projectButton.title = `Project: ${name}. Click to switch or manage projects.`;
  const downloadLabel =
    currentProject === null
      ? "Download open files (.json)"
      : "Download project (.json)";
  projectDownloadButton.title = downloadLabel;
  projectDownloadButton.setAttribute("aria-label", downloadLabel);
  if (!projectMenu.hidden) renderProjectMenu();
}

function renderProjectMenu() {
  projectMenu.replaceChildren();
  const item = (
    label: string,
    action: () => void,
    opts: { checked?: boolean; disabled?: boolean; icon?: Element } = {},
  ) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute(
      "role",
      opts.checked === undefined ? "menuitem" : "menuitemradio",
    );
    if (opts.checked !== undefined)
      b.setAttribute("aria-checked", String(opts.checked));
    b.className = "menu-item" + (opts.checked ? " checked" : "");
    b.textContent = label;
    if (opts.icon) {
      const icon = opts.icon.cloneNode(true) as Element;
      icon.classList.add("menu-icon");
      b.prepend(icon);
    }
    b.disabled = !!opts.disabled;
    b.addEventListener("click", () => {
      closeProjectMenu();
      action();
    });
    projectMenu.appendChild(b);
  };
  const separator = () => {
    const d = document.createElement("div");
    d.className = "menu-separator";
    d.setAttribute("role", "separator");
    projectMenu.appendChild(d);
  };
  item(NO_PROJECT_NAME, () => switchProject(null), {
    checked: currentProject === null,
  });
  for (const p of sortProjects(listProjects(localStorage))) {
    item(p.name, () => switchProject(p.id), {
      checked: p.id === currentProject,
    });
  }
  separator();
  const inProject = currentProject !== null;
  item("New project…", () => newProject(false));
  item("New project from open files…", () => newProject(true));
  item("Rename project…", renameCurrentProject, { disabled: !inProject });
  item("Delete project…", deleteCurrentProject, { disabled: !inProject });
  separator();
  item(
    inProject ? "Download project…" : "Download open files…",
    exportCurrentProject,
    // The same icon as the download button next to the project name.
    { icon: projectDownloadButton.querySelector("svg") ?? undefined },
  );
  item("Open project file…", () => projectInput.click());
}

function menuItems(): HTMLButtonElement[] {
  return [
    ...projectMenu.querySelectorAll<HTMLButtonElement>(".menu-item"),
  ].filter((b) => !b.disabled);
}

function openProjectMenu() {
  renderProjectMenu();
  projectMenu.hidden = false;
  projectButton.setAttribute("aria-expanded", "true");
  const items = menuItems();
  (items.find((b) => b.classList.contains("checked")) ?? items[0])?.focus();
}

function closeProjectMenu(refocus = false) {
  if (projectMenu.hidden) return;
  projectMenu.hidden = true;
  projectButton.setAttribute("aria-expanded", "false");
  if (refocus) projectButton.focus();
}

function switchProject(id: string | null) {
  if (id !== currentProject) openProject(id);
}

projectButton.addEventListener("click", () => {
  if (projectMenu.hidden) openProjectMenu();
  else closeProjectMenu();
});

projectButton.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && projectMenu.hidden) {
    e.preventDefault();
    openProjectMenu();
  }
});

projectMenu.addEventListener("keydown", (e) =>
  menuKeydown(e, projectMenu, closeProjectMenu),
);

document.addEventListener("pointerdown", (e) => {
  const t = e.target as Node;
  if (!projectMenu.contains(t) && !projectButton.contains(t))
    closeProjectMenu();
});

projectDownloadButton.addEventListener("click", () => exportCurrentProject());

// Saves the open workspace, then opens `id` (null = "Without project").
// `saveCurrent` is false when the open project has just been deleted.
function openProject(id: string | null, saveCurrent = true): boolean {
  let ws: Workspace | null;
  if (id === null) {
    ws = loadLegacyWorkspace(localStorage, DEFAULT_FILENAME) ?? {
      tabs: [{ filename: DEFAULT_FILENAME, source: "" }],
      active: 0,
      main: null,
    };
  } else {
    ws = loadProjectWorkspace(localStorage, id, DEFAULT_FILENAME);
    if (!ws) {
      alert("This project's files could not be read.");
      renderProjects();
      return false;
    }
  }
  if (saveCurrent) {
    captureView();
    saveTabs();
  }
  currentProject = id;
  ({ tabs, active, main } = ws);
  try {
    setCurrentProjectId(localStorage, id);
  } catch {}
  showTab(tabs[active]);
  renderProjects();
  renderTabs();
  compile();
  syncScroll();
  return true;
}

function storeNewProject(name: string, ws: Workspace) {
  let id: string;
  try {
    id = createProject(localStorage, name, ws).id;
  } catch (e) {
    alert(`Could not create the project: ${(e as Error).message}`);
    renderProjects();
    return;
  }
  openProject(id);
}

async function askProjectName(
  message: string,
  value: string,
  exceptId: string | null = null,
): Promise<string | null> {
  return askPrompt(message, value, (v) =>
    validateProjectName(listProjects(localStorage), v, exceptId),
  );
}

async function newProject(fromOpenFiles: boolean) {
  const name = await askProjectName(
    fromOpenFiles
      ? "Name of the new project (the open files are copied into it):"
      : "Name of the new project:",
    nextProjectName(listProjects(localStorage)),
  );
  if (name === null) return;
  captureView();
  const ws: Workspace = fromOpenFiles
    ? structuredClone(workspace())
    : {
        tabs: [{ filename: DEFAULT_FILENAME, source: "" }],
        active: 0,
        main: null,
      };
  storeNewProject(name, ws);
}

async function renameCurrentProject() {
  const id = currentProject;
  if (id === null) return;
  const name = await askProjectName(
    "New name of the project:",
    currentProjectName(),
    id,
  );
  if (name === null) return;
  try {
    renameProject(localStorage, id, name);
  } catch (e) {
    alert(`Could not rename the project: ${(e as Error).message}`);
  }
  renderProjects();
}

async function deleteCurrentProject() {
  const id = currentProject;
  if (id === null) return;
  const ok = await askConfirm(
    `Delete project "${currentProjectName()}" and all its files? ` +
      "This cannot be undone. Download it first if you may need it.",
  );
  if (!ok) return;
  try {
    deleteProject(localStorage, id);
  } catch (e) {
    alert(`Could not delete the project: ${(e as Error).message}`);
    return;
  }
  openProject(null, false);
}

function exportCurrentProject() {
  captureView();
  saveTabs();
  const name = currentProjectName();
  const data = exportProject(name, workspace());
  const base =
    name
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
      .replace(/\s+/g, " ") || "project";
  downloadBlob(
    JSON.stringify(data, null, 2) + "\n",
    `${base}.asm8.json`,
    "application/json",
  );
}

projectInput.addEventListener("change", async () => {
  const f = projectInput.files?.[0];
  projectInput.value = "";
  if (!f) return;
  let parsed: ReturnType<typeof parseProjectFile>;
  try {
    parsed = parseProjectFile(await f.text());
  } catch (e) {
    alert(`Could not load "${f.name}": ${(e as Error).message}`);
    return;
  }
  const fallback = f.name.replace(/(\.asm8)?\.json$/i, "");
  const name = uniqueProjectName(
    listProjects(localStorage),
    parsed.name || fallback,
  );
  storeNewProject(name, parsed.workspace);
});

// Persist caret/scroll of the active tab when the page goes away so a
// reload lands where the user left off (input already saves on each edit).
window.addEventListener("pagehide", () => {
  captureView();
  saveTabs();
});

(async () => {
  await loadTabsFromStorage();
  showTab(tabs[active]);
  renderProjects();
  renderTabs();
  onChange();
})();
