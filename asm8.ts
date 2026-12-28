// asm8.ts - Intel 8080 two-pass assembler

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, basename, resolve, isAbsolute } from "node:path";

export interface Section {
  start: number;
  end: number;
  data: number[];
  name?: string;
}

export class AsmError extends Error {
  line: number;
  column: number;
  source: string;
  file?: string;
  constructor(
    message: string,
    line: number,
    source: string,
    column = 1,
    file?: string,
  ) {
    super(message);
    this.name = "AsmError";
    this.line = line;
    this.source = source;
    this.column = column;
    this.file = file;
  }
}

function firstNonSpaceCol(s: string): number {
  const m = s.match(/\S/);
  return m ? (m.index ?? 0) + 1 : 1;
}

const REG8: Record<string, number> = {
  B: 0,
  C: 1,
  D: 2,
  E: 3,
  H: 4,
  L: 5,
  M: 6,
  A: 7,
};

const REG_PAIR: Record<string, number> = {
  B: 0,
  D: 1,
  H: 2,
  SP: 3,
};

const REG_PAIR_PUSH: Record<string, number> = {
  B: 0,
  D: 1,
  H: 2,
  PSW: 3,
};

const IMPLIED: Record<string, number> = {
  NOP: 0x00,
  HLT: 0x76,
  RET: 0xc9,
  XCHG: 0xeb,
  EI: 0xfb,
  DI: 0xf3,
  CMA: 0x2f,
  STC: 0x37,
  CMC: 0x3f,
  DAA: 0x27,
  RLC: 0x07,
  RRC: 0x0f,
  RAL: 0x17,
  RAR: 0x1f,
  PCHL: 0xe9,
  SPHL: 0xf9,
  XTHL: 0xe3,
  RNZ: 0xc0,
  RZ: 0xc8,
  RNC: 0xd0,
  RC: 0xd8,
  RPO: 0xe0,
  RPE: 0xe8,
  RP: 0xf0,
  RM: 0xf8,
};

const ALU_REG: Record<string, number> = {
  ADD: 0x80,
  ADC: 0x88,
  SUB: 0x90,
  SBB: 0x98,
  ANA: 0xa0,
  XRA: 0xa8,
  ORA: 0xb0,
  CMP: 0xb8,
};

const ALU_IMM: Record<string, number> = {
  ADI: 0xc6,
  ACI: 0xce,
  SUI: 0xd6,
  SBI: 0xde,
  ANI: 0xe6,
  XRI: 0xee,
  ORI: 0xf6,
  CPI: 0xfe,
};

const ADDR16: Record<string, number> = {
  JMP: 0xc3,
  JNZ: 0xc2,
  JZ: 0xca,
  JNC: 0xd2,
  JC: 0xda,
  JPO: 0xe2,
  JPE: 0xea,
  JP: 0xf2,
  JM: 0xfa,
  CALL: 0xcd,
  CNZ: 0xc4,
  CZ: 0xcc,
  CNC: 0xd4,
  CC: 0xdc,
  CPO: 0xe4,
  CPE: 0xec,
  CP: 0xf4,
  CM: 0xfc,
  LDA: 0x3a,
  STA: 0x32,
  LHLD: 0x2a,
  SHLD: 0x22,
};

const ALL_MNEMONICS = new Set<string>([
  ...Object.keys(IMPLIED),
  ...Object.keys(ALU_REG),
  ...Object.keys(ALU_IMM),
  ...Object.keys(ADDR16),
  "MOV",
  "MVI",
  "INR",
  "DCR",
  "LXI",
  "DAD",
  "INX",
  "DCX",
  "PUSH",
  "POP",
  "LDAX",
  "STAX",
  "IN",
  "OUT",
  "RST",
  "DB",
  "DW",
  "DS",
  "ALIGN",
  "ORG",
  "SECTION",
  "END",
  "EQU",
]);

// .if <cond> → jump to _else when cond is FALSE (inverted).
const INVERT_JUMP: Record<string, string> = {
  Z: "JNZ",
  NZ: "JZ",
  C: "JNC",
  NC: "JC",
  PO: "JPE",
  PE: "JPO",
  P: "JM",
  M: "JP",
  "==": "JNZ",
  "<>": "JZ",
};

interface PPLine {
  text: string;
  orig: number;
  file?: string;
  // Source line as written, when `text` differs from it because of macro
  // expansion or a skipped #ifdef branch. Used in listings and errors.
  src?: string;
}

export interface IncludeResult {
  source: string;
  resolvedFile: string;
}

export interface AsmOptions {
  file?: string;
  readInclude?: (path: string, fromFile?: string) => IncludeResult;
}

interface IfFrame {
  id: number;
  sawElse: boolean;
  line: number;
  source: string;
}

interface ProcFrame {
  regs: string[];
  line: number;
  source: string;
  exitLabel: string;
  returnUsed: boolean;
}

interface Macro {
  // undefined for object-like macros, [] for `#define F() ...`
  params?: string[];
  body: string;
}

interface IfdefFrame {
  // whether the code around the whole #ifdef block is assembled
  outer: boolean;
  // whether the current branch is assembled
  active: boolean;
  sawElse: boolean;
  line: number;
  source: string;
}

const VALID_PROC_REGS = new Set(["PSW", "B", "D", "H"]);

function popsAndRet(regs: string[], orig: number, file?: string): PPLine[] {
  const out: PPLine[] = [];
  for (let k = regs.length - 1; k >= 0; k--) {
    out.push({ text: `\tPOP ${regs[k]}`, orig, file });
  }
  out.push({ text: `\tRET`, orig, file });
  return out;
}

interface PPContext {
  counter: { n: number };
  procCounter: { n: number };
  includeStack: string[];
  macros: Map<string, Macro>;
  readInclude?: (path: string, fromFile?: string) => IncludeResult;
}

function preprocess(source: string, opts?: AsmOptions): PPLine[] {
  const ctx: PPContext = {
    counter: { n: 0 },
    procCounter: { n: 0 },
    includeStack: opts?.file ? [opts.file] : [],
    macros: new Map(),
    readInclude: opts?.readInclude,
  };
  return preprocessImpl(source, opts?.file, ctx);
}

// Index just past the string or character literal that starts at `i`.
function skipQuoted(s: string, i: number): number {
  const quote = s[i];
  let j = i + 1;
  while (j < s.length && s[j] !== quote) j += s[j] === "\\" ? 2 : 1;
  return Math.min(j + 1, s.length);
}

const MAX_EXPANSION_LENGTH = 65536;

// Replace identifiers outside of string literals. `replace` returns the
// replacement text and the index where scanning continues, or undefined to
// keep the word. Numbers (`0FFh`), `@name` and `.name` are never replaced.
function replaceWords(
  s: string,
  replace: (
    word: string,
    end: number,
  ) => { text: string; end: number } | undefined,
): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    let end = i + 1;
    if (s[i] === '"' || s[i] === "'") {
      end = skipQuoted(s, i);
    } else if (/\w/.test(s[i])) {
      while (end < s.length && /\w/.test(s[end])) end++;
      const prefixed = i > 0 && (s[i - 1] === "@" || s[i - 1] === ".");
      if (!prefixed && !/[0-9]/.test(s[i])) {
        const r = replace(s.slice(i, end), end);
        if (r) {
          out += r.text;
          if (out.length > MAX_EXPANSION_LENGTH) {
            throw new Error("macro expansion is too long");
          }
          i = r.end;
          continue;
        }
      }
    }
    out += s.slice(i, end);
    i = end;
  }
  return out;
}

// Parse macro call arguments; `open` is the index of the "(".
function macroArgs(
  s: string,
  open: number,
  name: string,
): { args: string[]; end: number } {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  let i = open;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      i = skipQuoted(s, i);
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (depth === 0 || (depth === 1 && c === ",")) {
      args.push(s.slice(start, i).trim());
      start = i + 1;
    }
    i++;
    if (depth === 0) return { args, end: i };
  }
  throw new Error(`missing ")" in call of macro ${name}`);
}

// Expand macros the way the C preprocessor does: arguments are expanded
// first, the result is scanned again, and a macro is not expanded inside its
// own expansion (`active`), so recursion always terminates.
function expandMacros(
  s: string,
  macros: Map<string, Macro>,
  active: string[] = [],
): string {
  return replaceWords(s, (name, end) => {
    const macro = macros.get(name);
    if (!macro || active.includes(name)) return undefined;
    let body = macro.body;
    const params = macro.params;
    if (params) {
      let open = end;
      while (open < s.length && /\s/.test(s[open])) open++;
      if (s[open] !== "(") return undefined;
      const call = macroArgs(s, open, name);
      end = call.end;
      const args =
        params.length === 0 && call.args.length === 1 && call.args[0] === ""
          ? []
          : call.args;
      if (args.length !== params.length) {
        throw new Error(
          `macro ${name} expects ${params.length} argument(s), got ${args.length}`,
        );
      }
      const expanded = args.map((a) => expandMacros(a, macros, active));
      body = replaceWords(body, (word, wordEnd) => {
        const k = params.indexOf(word);
        return k < 0 ? undefined : { text: expanded[k], end: wordEnd };
      });
    }
    return { text: expandMacros(body, macros, [...active, name]), end };
  });
}

// Drop empty statements left between `\` separators by macros that expand to
// nothing, e.g. `nop \ LOG(1) \ hlt`.
function dropEmptyStatements(s: string): string {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] === '"' || s[i] === "'") {
      i = skipQuoted(s, i);
      continue;
    }
    if (
      s[i] === "\\" &&
      /\s/.test(s[i - 1] ?? " ") &&
      /\s/.test(s[i + 1] ?? " ")
    ) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  parts.push(s.slice(start));
  const kept = parts.filter((p) => p.trim());
  return kept.length === parts.length
    ? s
    : kept.map((p) => p.trim()).join(" \\ ");
}

function defineMacro(text: string, macros: Map<string, Macro>): void {
  const m = text.match(/^([A-Za-z_]\w*)(?:\(([^)]*)\)(.*)|\s+(.*))?$/);
  if (!m) throw new Error("invalid #define, expected NAME or NAME(args)");
  const name = m[1];
  const body = (m[3] ?? m[4] ?? "").trim();
  if (/(^|\s)\\$/.test(body)) {
    throw new Error("#define must fit on one line");
  }
  let params: string[] | undefined;
  if (m[2] !== undefined) {
    params = m[2].trim() ? m[2].split(",").map((p) => p.trim()) : [];
    for (const p of params) {
      if (!/^[A-Za-z_]\w*$/.test(p)) {
        throw new Error(`invalid parameter of macro ${name}: "${p}"`);
      }
    }
    if (new Set(params).size !== params.length) {
      throw new Error(`duplicate parameter of macro ${name}`);
    }
  }
  const old = macros.get(name);
  if (old && (old.body !== body || old.params?.join() !== params?.join())) {
    throw new Error(`macro ${name} is already defined (use #undef first)`);
  }
  macros.set(name, { params, body });
}

// Handle a `#...` directive. Returns false when the line isn't one.
function macroDirective(
  bare: string,
  orig: number,
  line: string,
  stack: IfdefFrame[],
  macros: Map<string, Macro>,
): boolean {
  const m = bare.match(
    /^#\s*(define|undef|ifdef|ifndef|else|endif|if|elif)\b\s*(.*)$/i,
  );
  if (!m) return false;
  const directive = m[1].toLowerCase();
  const rest = m[2];
  const top = stack[stack.length - 1];
  const active = top?.active ?? true;

  if (directive === "if" || directive === "elif") {
    throw new Error(`#${directive} is not supported, use #ifdef or #ifndef`);
  }
  if (directive === "else" || directive === "endif") {
    if (!top) throw new Error(`#${directive} without #ifdef`);
    if (rest) throw new Error(`unexpected text after #${directive}`);
    if (directive === "endif") {
      stack.pop();
    } else {
      if (top.sawElse) throw new Error("duplicate #else");
      top.sawElse = true;
      top.active = top.outer && !top.active;
    }
    return true;
  }
  if (directive === "define") {
    if (active) defineMacro(rest, macros);
    return true;
  }
  if (!/^[A-Za-z_]\w*$/.test(rest)) {
    throw new Error(`#${directive} requires a single name`);
  }
  if (directive === "undef") {
    if (active) macros.delete(rest);
    return true;
  }
  stack.push({
    outer: active,
    active: active && macros.has(rest) === (directive === "ifdef"),
    sawElse: false,
    line: orig,
    source: line,
  });
  return true;
}

function preprocessImpl(
  source: string,
  file: string | undefined,
  ctx: PPContext,
): PPLine[] {
  const lines = source.split("\n");
  const out: PPLine[] = [];
  const stack: IfFrame[] = [];
  const ifdefs: IfdefFrame[] = [];
  let proc: ProcFrame | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const orig = i + 1;
    const code = stripComment(line).trim();
    let bare = code;
    try {
      const isDirective = macroDirective(code, orig, line, ifdefs, ctx.macros);
      if (isDirective || ifdefs[ifdefs.length - 1]?.active === false) {
        out.push({ text: "", orig, file, src: line });
        continue;
      }
      const expanded = expandMacros(code, ctx.macros);
      if (expanded !== code) bare = dropEmptyStatements(expanded).trim();
    } catch (e) {
      throw new AsmError(
        (e as Error).message,
        orig,
        line,
        firstNonSpaceCol(line),
        file,
      );
    }

    const incMatch = bare.match(/^\.?include\s+(.+)$/i);
    if (incMatch) {
      const arg = incMatch[1].trim();
      const m1 = arg.match(/^"([^"]*)"$/);
      const m2 = arg.match(/^'([^']*)'$/);
      const m3 = arg.match(/^[^\s"']+$/);
      const path = m1?.[1] ?? m2?.[1] ?? m3?.[0];
      if (path === undefined) {
        throw new AsmError(
          'invalid include filename, expected include "foo.inc" or include foo.inc',
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      if (!ctx.readInclude) {
        throw new AsmError(
          "include is not supported in this environment",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      let result: IncludeResult;
      try {
        result = ctx.readInclude(path, file);
      } catch (e) {
        throw new AsmError(
          `cannot read include "${path}": ${(e as Error).message}`,
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      if (ctx.includeStack.includes(result.resolvedFile)) {
        const chain = [...ctx.includeStack, result.resolvedFile].join(" -> ");
        throw new AsmError(
          `circular include: ${chain}`,
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      ctx.includeStack.push(result.resolvedFile);
      const nested = preprocessImpl(result.source, result.resolvedFile, ctx);
      ctx.includeStack.pop();
      out.push(...nested);
      continue;
    }

    const ifMatch = bare.match(/^\.?if\s+(\S+)\s*$/i);
    if (ifMatch) {
      const cond = ifMatch[1].toUpperCase();
      const jmp = INVERT_JUMP[cond];
      if (!jmp) {
        throw new AsmError(
          `unknown .if condition: ${ifMatch[1]}`,
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      const id = ctx.counter.n++;
      stack.push({ id, sawElse: false, line: orig, source: line });
      out.push({ text: `\t${jmp} @_if_${id}_else`, orig, file });
      continue;
    }

    if (/^\.?else\s*$/i.test(bare)) {
      const top = stack[stack.length - 1];
      if (!top) {
        throw new AsmError(
          ".else without .if",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      if (top.sawElse) {
        throw new AsmError(
          "duplicate .else",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      top.sawElse = true;
      out.push({ text: `\tJMP @_if_${top.id}_exit`, orig, file });
      out.push({ text: `@_if_${top.id}_else:`, orig, file });
      continue;
    }

    if (/^\.?endif\s*$/i.test(bare)) {
      const top = stack.pop();
      if (!top) {
        throw new AsmError(
          ".endif without .if",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      const suffix = top.sawElse ? "exit" : "else";
      out.push({ text: `@_if_${top.id}_${suffix}:`, orig, file });
      continue;
    }

    const procMatch = bare.match(/^([A-Za-z_]\w*):?\s+\.?proc\b\s*(.*)$/i);
    if (procMatch && !ALL_MNEMONICS.has(procMatch[1].toUpperCase())) {
      if (proc) {
        throw new AsmError(
          "nested .proc not allowed",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      const name = procMatch[1];
      const regsRaw = procMatch[2].trim();
      const regs: string[] = [];
      if (regsRaw) {
        for (const r of regsRaw.split(/[,\s]+/)) {
          if (!r) continue;
          const up = r.toUpperCase();
          if (!VALID_PROC_REGS.has(up)) {
            throw new AsmError(
              `invalid .proc register: ${r} (expected PSW, B, D, or H)`,
              orig,
              line,
              firstNonSpaceCol(line),
              file,
            );
          }
          regs.push(up);
        }
      }
      const id = ctx.procCounter.n++;
      proc = {
        regs,
        line: orig,
        source: line,
        exitLabel: `__proc_${id}_exit`,
        returnUsed: false,
      };
      out.push({ text: `${name}:`, orig, file });
      for (const r of regs) {
        out.push({ text: `\tPUSH ${r}`, orig, file });
      }
      continue;
    }

    // Dotted .proc always triggers the missing-label error; dotless "proc"
    // only when followed by args (so a label named "proc:" still works).
    if (/^\.proc(\s|$)/i.test(bare) || /^proc\s+\S/i.test(bare)) {
      throw new AsmError(
        ".proc requires a label",
        orig,
        line,
        firstNonSpaceCol(line),
        file,
      );
    }

    if (/^\.?endp\s*$/i.test(bare)) {
      if (!proc) {
        throw new AsmError(
          ".endp without .proc",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      if (proc.returnUsed) {
        out.push({ text: `${proc.exitLabel}:`, orig, file });
      }
      out.push(...popsAndRet(proc.regs, orig, file));
      proc = null;
      continue;
    }

    if (/^\.?return\s*$/i.test(bare)) {
      if (!proc) {
        throw new AsmError(
          ".return outside .proc",
          orig,
          line,
          firstNonSpaceCol(line),
          file,
        );
      }
      if (proc.regs.length === 0) {
        out.push({ text: `\tRET`, orig, file });
      } else {
        proc.returnUsed = true;
        out.push({ text: `\tJMP ${proc.exitLabel}`, orig, file });
      }
      continue;
    }

    if (bare === code) out.push({ text: line, orig, file });
    else out.push({ text: bare, orig, file, src: line });
  }

  if (ifdefs.length) {
    const top = ifdefs[ifdefs.length - 1];
    throw new AsmError(
      "#ifdef without #endif",
      top.line,
      top.source,
      firstNonSpaceCol(top.source),
      file,
    );
  }

  if (stack.length) {
    const top = stack[stack.length - 1];
    throw new AsmError(
      ".if without .endif",
      top.line,
      top.source,
      firstNonSpaceCol(top.source),
      file,
    );
  }

  if (proc) {
    throw new AsmError(
      ".proc without .endp",
      proc.line,
      proc.source,
      firstNonSpaceCol(proc.source),
      file,
    );
  }

  return out;
}

const MAX_STATEMENTS_PER_LINE = 10;

function splitStatements(
  line: string,
  max = MAX_STATEMENTS_PER_LINE,
): string[] {
  const src = stripComment(line);
  const out: string[] = [];
  let start = 0;
  let inQ = false;
  let qc = "";
  for (let i = 0; i + 2 < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === "\\" && i + 1 < src.length) {
        i++;
        continue;
      }
      if (c === qc) inQ = false;
      continue;
    }
    if (c === '"' || c === "'") {
      inQ = true;
      qc = c;
      continue;
    }
    if (
      c !== " " ||
      (src[i + 1] !== "/" && src[i + 1] !== "\\") ||
      src[i + 2] !== " "
    )
      continue;
    let j = i + 3;
    while (j < src.length && src[j] === " ") j++;
    let tokStart = j;
    if (src[j] === ".") j++;
    let tokEnd = j;
    while (tokEnd < src.length && /\w/.test(src[tokEnd])) tokEnd++;
    if (tokEnd === j) continue;
    let tok = src.slice(tokStart, tokEnd).toUpperCase();
    if (tok.startsWith(".")) tok = tok.slice(1);
    if (!ALL_MNEMONICS.has(tok)) continue;
    out.push(src.slice(start, i));
    start = i + 2;
    i += 2;
  }
  out.push(src.slice(start));
  if (out.length > max) {
    throw new Error(`too many statements on one line (max ${max})`);
  }
  return out;
}

function instrSize(m: string): number {
  if (m in IMPLIED) return 1;
  if (m in ALU_REG) return 1;
  if (m === "MOV" || m === "INR" || m === "DCR") return 1;
  if (m === "PUSH" || m === "POP") return 1;
  if (m === "DAD" || m === "INX" || m === "DCX") return 1;
  if (m === "LDAX" || m === "STAX") return 1;
  if (m === "RST") return 1;
  if (m === "MVI") return 2;
  if (m in ALU_IMM) return 2;
  if (m === "IN" || m === "OUT") return 2;
  if (m === "LXI") return 3;
  if (m in ADDR16) return 3;
  throw new Error(`unknown mnemonic: ${m}`);
}

const STRING_ESCAPES: Record<string, number> = {
  "\\": 0x5c,
  '"': 0x22,
  "'": 0x27,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  "0": 0x00,
};

function decodeString(text: string): number[] {
  const body = text.slice(1, -1);
  const out: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") {
      if (i + 1 >= body.length) throw new Error("dangling '\\' in string");
      const nxt = body[i + 1];
      if (!(nxt in STRING_ESCAPES)) {
        throw new Error(`unknown escape sequence '\\${nxt}'`);
      }
      out.push(STRING_ESCAPES[nxt]);
      i++;
    } else {
      out.push(c.charCodeAt(0));
    }
  }
  return out;
}

function stripComment(line: string): string {
  let inQ = false;
  let qc = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === "\\" && i + 1 < line.length) {
        i++;
        continue;
      }
      if (c === qc) inQ = false;
    } else if (c === '"' || c === "'") {
      inQ = true;
      qc = c;
    } else if (c === ";") return line.slice(0, i);
  }
  return line;
}

function splitOperands(s: string): string[] {
  const r: string[] = [];
  let current = "";
  let inQ = false;
  let qc = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      current += c;
      if (c === "\\" && i + 1 < s.length) {
        current += s[i + 1];
        i++;
        continue;
      }
      if (c === qc) inQ = false;
    } else if (c === '"' || c === "'") {
      inQ = true;
      qc = c;
      current += c;
    } else if (c === ",") {
      r.push(current.trim());
      current = "";
    } else current += c;
  }
  if (current.trim()) r.push(current.trim());
  return r;
}

interface ParsedLine {
  label?: string;
  mnemonic?: string;
  operands: string[];
  isEqu?: boolean;
}

const DIRECTIVES = new Set([
  "ORG",
  "SECTION",
  "END",
  "DB",
  "DW",
  "DS",
  "ALIGN",
  "EQU",
]);

function stripDirectiveDot(s: string): string {
  if (s.startsWith(".") && DIRECTIVES.has(s.slice(1).toUpperCase())) {
    return s.slice(1);
  }
  return s;
}

const LABEL_RE = /^(?:[A-Za-z_]\w*|@\w+|\.\w+)$/;

function isMnemonic(tok: string): boolean {
  return ALL_MNEMONICS.has(stripDirectiveDot(tok).toUpperCase());
}

function parseLine(line: string): ParsedLine {
  let s = stripComment(line).trim();
  if (!s) return { operands: [] };

  let label: string | undefined;
  const ci = s.indexOf(":");
  if (ci > 0 && LABEL_RE.test(s.slice(0, ci).trim())) {
    label = s.slice(0, ci).trim();
    s = s.slice(ci + 1).trim();
  }
  if (!s) return { label, operands: [] };

  let si = s.search(/\s/);
  let first = si < 0 ? s : s.slice(0, si);
  let rest = si < 0 ? "" : s.slice(si).trim();

  // Colonless label: first token isn't a mnemonic but is a valid label
  // shape, and the next token is a mnemonic/directive.
  if (!label && rest && LABEL_RE.test(first) && !isMnemonic(first)) {
    const nextTok = rest.match(/^\S+/)?.[0] ?? "";
    if (isMnemonic(nextTok)) {
      label = first;
      si = rest.search(/\s/);
      first = si < 0 ? rest : rest.slice(0, si);
      rest = si < 0 ? "" : rest.slice(si).trim();
    }
  }

  const mnemonic = stripDirectiveDot(first);
  if (label && mnemonic.toUpperCase() === "EQU") {
    return {
      label,
      mnemonic: "EQU",
      operands: [rest],
      isEqu: true,
    };
  }

  return {
    label,
    mnemonic,
    operands: rest ? splitOperands(rest) : [],
  };
}

interface Token {
  kind: "num" | "id" | "op";
  val: string | number;
}

function tokenizeExpr(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    let c = expr[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (
      c === "'" &&
      i + 3 < expr.length &&
      expr[i + 1] === "\\" &&
      expr[i + 3] === "'"
    ) {
      const esc = expr[i + 2];
      if (!(esc in STRING_ESCAPES)) {
        throw new Error(`unknown escape sequence '\\${esc}'`);
      }
      tokens.push({ kind: "num", val: STRING_ESCAPES[esc] });
      i += 4;
      continue;
    }
    if (c === "'" && i + 2 < expr.length && expr[i + 2] === "'") {
      tokens.push({ kind: "num", val: expr.charCodeAt(i + 1) });
      i += 3;
      continue;
    }
    if (c === "$") {
      tokens.push({ kind: "id", val: "$" });
      i++;
      continue;
    }
    if (c === "@") {
      let j = i + 1;
      while (j < expr.length && /\w/.test(expr[j])) j++;
      if (j === i + 1) throw new Error("expected identifier after '@'");
      tokens.push({ kind: "id", val: expr.slice(i, j) });
      i = j;
      continue;
    }
    if (c === ".") {
      let j = i + 1;
      while (j < expr.length && /\w/.test(expr[j])) j++;
      // A lone "." is the current address, same as "$".
      const val = j === i + 1 ? "$" : expr.slice(i, j);
      tokens.push({ kind: "id", val });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < expr.length && /[0-9A-Za-z_]/.test(expr[j])) j++;
      const text = expr.slice(i, j);
      if (/^[0-9A-Fa-f]+[hH]$/.test(text)) {
        tokens.push({ kind: "num", val: parseInt(text.slice(0, -1), 16) });
      } else if (/^[01]+[bB]$/.test(text)) {
        tokens.push({ kind: "num", val: parseInt(text.slice(0, -1), 2) });
      } else if (/^[0-9]+$/.test(text)) {
        tokens.push({ kind: "num", val: parseInt(text, 10) });
      } else if (/^[0-9A-Fa-f]+$/.test(text)) {
        throw new Error(`invalid number: ${text} (missing 'h' suffix?)`);
      } else {
        throw new Error(`invalid number: ${text}`);
      }
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < expr.length && /\w/.test(expr[j])) j++;
      tokens.push({ kind: "id", val: expr.slice(i, j) });
      i = j;
      continue;
    }
    if (c === "<" && expr[i + 1] === "<") {
      tokens.push({ kind: "op", val: "<<" });
      i += 2;
      continue;
    }
    if (c === ">" && expr[i + 1] === ">") {
      tokens.push({ kind: "op", val: ">>" });
      i += 2;
      continue;
    }
    if ("+-*/%&|^~()".includes(c)) {
      tokens.push({ kind: "op", val: c });
      i++;
      continue;
    }
    throw new Error(`unexpected character in expression: '${c}'`);
  }
  return tokens;
}

function evalExpr(
  expr: string,
  symbols: Map<string, number>,
  pc = 0,
  lastLabel = "",
): number {
  const tokens = tokenizeExpr(expr);
  let pos = 0;

  function peek(): Token | undefined {
    return tokens[pos];
  }
  function next(): Token {
    return tokens[pos++];
  }
  function isOp(val: string): boolean {
    const t = peek();
    return t !== undefined && t.kind === "op" && t.val === val;
  }

  function atom(): number {
    const t = peek();
    if (!t) throw new Error("unexpected end of expression");
    if (t.kind === "num") {
      next();
      return t.val as number;
    }
    if (t.kind === "id") {
      next();
      const raw = t.val as string;
      if (raw === "$") return pc;
      const upper = raw.toUpperCase();
      if (upper === "LOW" || upper === "HIGH") {
        if (!isOp("(")) throw new Error(`${upper} requires parentheses`);
        next();
        const v = parseOr();
        if (!isOp(")")) throw new Error("expected ')'");
        next();
        return upper === "LOW" ? v & 0xff : (v >> 8) & 0xff;
      }
      let name = raw;
      if (name.startsWith("@") || name.startsWith(".")) {
        if (!lastLabel) throw new Error(`local label without scope: ${raw}`);
        name = lastLabel + name;
      }
      const k = name.toUpperCase();
      if (symbols.has(k)) return symbols.get(k)!;
      throw new Error(`unknown symbol: ${raw}`);
    }
    if (t.kind === "op" && t.val === "(") {
      next();
      const v = parseOr();
      if (!isOp(")")) throw new Error("expected ')'");
      next();
      return v;
    }
    throw new Error(`unexpected token: ${t.val}`);
  }

  function unary(): number {
    if (isOp("-")) {
      next();
      return -unary() & 0xffff;
    }
    if (isOp("+")) {
      next();
      return unary();
    }
    if (isOp("~")) {
      next();
      return ~unary() & 0xffff;
    }
    return atom();
  }

  function multiplicative(): number {
    let v = unary();
    while (isOp("*") || isOp("/") || isOp("%")) {
      const op = next().val;
      let r = unary();
      if (op === "*") v = (v * r) & 0xffff;
      else if (op === "/") v = Math.trunc(v / r) & 0xffff;
      else v = (v % r) & 0xffff;
    }
    return v;
  }

  function additive(): number {
    let v = multiplicative();
    while (isOp("+") || isOp("-")) {
      const op = next().val;
      let r = multiplicative();
      v = op === "+" ? (v + r) & 0xffff : (v - r) & 0xffff;
    }
    return v;
  }

  function shift(): number {
    let v = additive();
    while (isOp("<<") || isOp(">>")) {
      const op = next().val;
      let r = additive();
      v = op === "<<" ? (v << r) & 0xffff : (v >>> r) & 0xffff;
    }
    return v;
  }

  function parseAnd(): number {
    let v = shift();
    while (isOp("&")) {
      next();
      v = v & shift();
    }
    return v;
  }

  function parseXor(): number {
    let v = parseAnd();
    while (isOp("^")) {
      next();
      v = (v ^ parseAnd()) & 0xffff;
    }
    return v;
  }

  function parseOr(): number {
    let v = parseXor();
    while (isOp("|")) {
      next();
      v = (v | parseXor()) & 0xffff;
    }
    return v;
  }

  const result = parseOr();
  if (pos < tokens.length)
    throw new Error(`unexpected token: ${tokens[pos].val}`);
  return result;
}

function expectOps(m: string, ops: string[], n: number): void {
  if (ops.length !== n) {
    throw new Error(
      `${m} takes ${n} operand${n === 1 ? "" : "s"}, got ${ops.length}`,
    );
  }
}

function reg8(m: string, op: string): number {
  const r = REG8[op.toUpperCase()];
  if (r === undefined) {
    throw new Error(
      `${m}: invalid register '${op}' (expected B C D E H L M A)`,
    );
  }
  return r;
}

function regPair(
  m: string,
  op: string,
  allowed: Record<string, number>,
): number {
  const names = Object.keys(allowed).join(" ");
  const r = allowed[op.toUpperCase()];
  if (r === undefined) {
    throw new Error(`${m}: invalid register pair '${op}' (expected ${names})`);
  }
  return r;
}

// evalExpr yields 16-bit unsigned values, so a negative constant such as
// -1 arrives as 0FFFFh. Accept 0..0FFh as well as 0FF00h..0FFFFh (i.e.
// -256..-1 in two's complement), matching ASM80's -256..255 rule.
function imm8(m: string, v: number): number {
  const neg = v >= 0xff00 && v <= 0xffff;
  if (v < -128 || (v > 0xff && !neg)) {
    throw new Error(`${m}: 8-bit value out of range: ${v}`);
  }
  return v & 0xff;
}

function imm16(m: string, v: number): [number, number] {
  if (v < -0x8000 || v > 0xffff) {
    throw new Error(`${m}: 16-bit value out of range: ${v}`);
  }
  return [v & 0xff, (v >> 8) & 0xff];
}

const LDAX_STAX_PAIRS: Record<string, number> = { B: 0, D: 1 };

function encode(
  m: string,
  ops: string[],
  symbols: Map<string, number>,
  pc = 0,
  lastLabel = "",
): number[] {
  if (m in IMPLIED) {
    expectOps(m, ops, 0);
    return [IMPLIED[m]];
  }
  if (m in ALU_REG) {
    expectOps(m, ops, 1);
    return [ALU_REG[m] | reg8(m, ops[0])];
  }
  if (m in ALU_IMM) {
    expectOps(m, ops, 1);
    return [ALU_IMM[m], imm8(m, evalExpr(ops[0], symbols, pc, lastLabel))];
  }
  if (m in ADDR16) {
    expectOps(m, ops, 1);
    const [lo, hi] = imm16(m, evalExpr(ops[0], symbols, pc, lastLabel));
    return [ADDR16[m], lo, hi];
  }

  if (m === "MOV") {
    expectOps(m, ops, 2);
    const dst = reg8(m, ops[0]);
    const src = reg8(m, ops[1]);
    if (dst === 6 && src === 6) {
      throw new Error("MOV M,M is not a valid instruction (encodes to HLT)");
    }
    return [0x40 | (dst << 3) | src];
  }
  if (m === "MVI") {
    expectOps(m, ops, 2);
    return [
      0x06 | (reg8(m, ops[0]) << 3),
      imm8(m, evalExpr(ops[1], symbols, pc, lastLabel)),
    ];
  }
  if (m === "INR") {
    expectOps(m, ops, 1);
    return [0x04 | (reg8(m, ops[0]) << 3)];
  }
  if (m === "DCR") {
    expectOps(m, ops, 1);
    return [0x05 | (reg8(m, ops[0]) << 3)];
  }
  if (m === "LXI") {
    expectOps(m, ops, 2);
    const [lo, hi] = imm16(m, evalExpr(ops[1], symbols, pc, lastLabel));
    return [0x01 | (regPair(m, ops[0], REG_PAIR) << 4), lo, hi];
  }
  if (m === "DAD") {
    expectOps(m, ops, 1);
    return [0x09 | (regPair(m, ops[0], REG_PAIR) << 4)];
  }
  if (m === "INX") {
    expectOps(m, ops, 1);
    return [0x03 | (regPair(m, ops[0], REG_PAIR) << 4)];
  }
  if (m === "DCX") {
    expectOps(m, ops, 1);
    return [0x0b | (regPair(m, ops[0], REG_PAIR) << 4)];
  }
  if (m === "PUSH") {
    expectOps(m, ops, 1);
    return [0xc5 | (regPair(m, ops[0], REG_PAIR_PUSH) << 4)];
  }
  if (m === "POP") {
    expectOps(m, ops, 1);
    return [0xc1 | (regPair(m, ops[0], REG_PAIR_PUSH) << 4)];
  }
  if (m === "LDAX") {
    expectOps(m, ops, 1);
    return [0x0a | (regPair(m, ops[0], LDAX_STAX_PAIRS) << 4)];
  }
  if (m === "STAX") {
    expectOps(m, ops, 1);
    return [0x02 | (regPair(m, ops[0], LDAX_STAX_PAIRS) << 4)];
  }
  if (m === "IN") {
    expectOps(m, ops, 1);
    return [0xdb, imm8(m, evalExpr(ops[0], symbols, pc, lastLabel))];
  }
  if (m === "OUT") {
    expectOps(m, ops, 1);
    return [0xd3, imm8(m, evalExpr(ops[0], symbols, pc, lastLabel))];
  }
  if (m === "RST") {
    expectOps(m, ops, 1);
    const n = evalExpr(ops[0], symbols, pc, lastLabel);
    if (n < 0 || n > 7) throw new Error(`RST: vector out of range 0..7: ${n}`);
    return [0xc7 | (n << 3)];
  }

  throw new Error(`cannot encode: ${m} ${ops.join(", ")}`);
}

function dbBytes(
  operands: string[],
  symbols: Map<string, number>,
  pc = 0,
  lastLabel = "",
): number[] {
  const out: number[] = [];
  for (const op of operands) {
    // `$` inside a DB list is the address of the current item, not of
    // the directive, so `db 1, $-x` == `db 1` / `db $-x` on two lines.
    const addr = pc + out.length;
    if (
      (op.startsWith('"') && op.endsWith('"') && op.length >= 2) ||
      (op.startsWith("'") && op.endsWith("'") && op.length >= 2)
    ) {
      for (const b of decodeString(op)) out.push(b);
    } else {
      out.push(evalExpr(op, symbols, addr, lastLabel) & 0xff);
    }
  }
  return out;
}

function dwBytes(
  operands: string[],
  symbols: Map<string, number>,
  pc = 0,
  lastLabel = "",
): number[] {
  const out: number[] = [];
  for (const op of operands) {
    // `$` is the address of the current word (see dbBytes).
    const v = evalExpr(op, symbols, pc + out.length, lastLabel) & 0xffff;
    out.push(v & 0xff, (v >> 8) & 0xff);
  }
  return out;
}

// DS and ALIGN share the `N [(fill)]` operand syntax.
function parseDs(
  m: string,
  operands: string[],
): { count: string; fill?: string } {
  if (operands.length !== 1)
    throw new Error(`${m} takes one operand: count [(fill)]`);
  const parts = operands[0].match(/^(.+?)\s+\((.+)\)\s*$/);
  if (parts) return { count: parts[1], fill: parts[2] };
  return { count: operands[0] };
}

function dsBytes(
  m: string,
  operands: string[],
  symbols: Map<string, number>,
  pc = 0,
  lastLabel = "",
): number[] {
  const { fill = "0" } = parseDs(m, operands);
  const n = countDs(m, operands, symbols, pc, lastLabel);
  const f = evalExpr(fill, symbols, pc, lastLabel) & 0xff;
  return new Array(n).fill(f);
}

// Number of bytes DS reserves, or ALIGN needs to reach the next multiple.
function countDs(
  m: string,
  operands: string[],
  symbols: Map<string, number>,
  pc = 0,
  lastLabel = "",
): number {
  const n = evalExpr(parseDs(m, operands).count, symbols, pc, lastLabel);
  if (m !== "ALIGN") return n;
  // Expressions wrap to 16 bits, so a negative boundary shows up as > 8000h.
  if (n < 1 || n > 0x8000) {
    throw new Error("ALIGN boundary must be between 1 and 8000h");
  }
  return (n - (pc % n)) % n;
}

function countDb(operands: string[]): number {
  let n = 0;
  for (const op of operands) {
    if (
      (op.startsWith('"') && op.endsWith('"') && op.length >= 2) ||
      (op.startsWith("'") && op.endsWith("'") && op.length >= 2)
    )
      n += decodeString(op).length;
    else n++;
  }
  return n;
}

export function asm(source: string, opts?: AsmOptions): Section[] {
  const pp = preprocess(source, opts);
  const symbols = new Map<string, number>();

  // Pass 1: collect symbols
  const pending: PendingEqu[] = [];
  let pc = 0;
  let lastLabel = "";
  let ended = false;
  for (let idx = 0; idx < pp.length && !ended; idx++) {
    const { text: line, orig, file, src = line } = pp[idx];
    try {
      for (const stmt of splitStatements(
        line,
        src === line ? undefined : Infinity,
      )) {
        const parts = parseLine(stmt);
        if (parts.label) {
          let labelName = parts.label;
          if (labelName.startsWith("@") || labelName.startsWith(".")) {
            if (!lastLabel)
              throw new Error(
                `local label without preceding normal label: ${labelName}`,
              );
            labelName = lastLabel + labelName;
          } else if (!parts.isEqu) {
            lastLabel = parts.label;
          }
          if (parts.isEqu) {
            tryDefineEqu(
              symbols,
              pending,
              labelName,
              parts.operands[0],
              pc,
              lastLabel,
              orig,
              src,
              file,
            );
            continue;
          }
          ensureSymbolFree(symbols, pending, labelName, orig, src, file);
          symbols.set(labelName.toUpperCase(), pc);
        }
        if (!parts.mnemonic) continue;
        const m = parts.mnemonic.toUpperCase();
        if (m === "EQU") continue;
        if (m === "ORG") {
          pc = evalExpr(parts.operands[0], symbols, pc, lastLabel);
          continue;
        }
        if (m === "SECTION") continue;
        if (m === "END") {
          ended = true;
          break;
        }
        if (m === "DB") {
          pc += countDb(parts.operands);
          continue;
        }
        if (m === "DW") {
          pc += parts.operands.length * 2;
          continue;
        }
        if (m === "DS" || m === "ALIGN") {
          pc += countDs(m, parts.operands, symbols, pc, lastLabel);
          continue;
        }
        pc += instrSize(m);
      }
    } catch (e) {
      if (e instanceof AsmError) throw e;
      throw new AsmError(
        (e as Error).message,
        orig,
        src,
        firstNonSpaceCol(src),
        file,
      );
    }
  }
  resolvePendingEqus(symbols, pending);

  // Pass 2: emit code
  const sections: Section[] = [];
  let current: Section | null = null;
  const sectionNames = new Set<string>();
  let lastLabel2 = "";

  let endedPass2 = false;
  for (let idx = 0; idx < pp.length && !endedPass2; idx++) {
    const { text: line, orig, file, src = line } = pp[idx];
    try {
      for (const stmt of splitStatements(
        line,
        src === line ? undefined : Infinity,
      )) {
        const parts = parseLine(stmt);
        if (
          parts.label &&
          !parts.label.startsWith("@") &&
          !parts.label.startsWith(".") &&
          !parts.isEqu
        ) {
          lastLabel2 = parts.label;
        }
        if (parts.isEqu || !parts.mnemonic) continue;
        const m = parts.mnemonic.toUpperCase();
        if (m === "EQU") continue;
        const curPc = current ? current.start + current.data.length : 0;
        if (m === "ORG") {
          if (current && current.data.length) {
            current.end = current.start + current.data.length - 1;
            sections.push(current);
          }
          const addr = evalExpr(parts.operands[0], symbols, curPc, lastLabel2);
          current = { start: addr, end: addr, data: [] };
          continue;
        }
        if (m === "SECTION") {
          if (!current) throw new Error("SECTION before ORG");
          const name = parts.operands[0];
          if (!name) throw new Error("SECTION requires a name");
          if (sectionNames.has(name.toUpperCase()))
            throw new Error(`duplicate section name: ${name}`);
          sectionNames.add(name.toUpperCase());
          current.name = name;
          continue;
        }
        if (m === "END") {
          endedPass2 = true;
          break;
        }
        if (!current) throw new Error("code before ORG");

        const bytes =
          m === "DB"
            ? dbBytes(parts.operands, symbols, curPc, lastLabel2)
            : m === "DW"
              ? dwBytes(parts.operands, symbols, curPc, lastLabel2)
              : m === "DS" || m === "ALIGN"
                ? dsBytes(m, parts.operands, symbols, curPc, lastLabel2)
                : encode(m, parts.operands, symbols, curPc, lastLabel2);
        current.data.push(...bytes);
      }
    } catch (e) {
      if (e instanceof AsmError) throw e;
      throw new AsmError(
        (e as Error).message,
        orig,
        src,
        firstNonSpaceCol(src),
        file,
      );
    }
  }

  if (current && current.data.length) {
    current.end = current.start + current.data.length - 1;
    sections.push(current);
  }
  return sections;
}

const LST_COL = 20;

function hex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, "0");
}

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, "0");
}

function fmtLst(prefix: string, source: string): string {
  let padded = prefix
    ? prefix.padEnd(Math.max(LST_COL, prefix.length + 1))
    : "".padEnd(LST_COL);
  return (padded + source).trimEnd();
}

interface PendingEqu {
  name: string;
  expr: string;
  pc: number;
  lastLabel: string;
  orig: number;
  line: string;
  file?: string;
}

function isUnknownSymbolErr(e: unknown): e is Error {
  return e instanceof Error && /^unknown symbol:/.test(e.message);
}

function ensureSymbolFree(
  symbols: Map<string, number>,
  pending: PendingEqu[],
  name: string,
  orig: number,
  line: string,
  file?: string,
): void {
  const upper = name.toUpperCase();
  if (
    symbols.has(upper) ||
    pending.some((p) => p.name.toUpperCase() === upper)
  ) {
    throw new AsmError(
      `duplicate symbol: ${name}`,
      orig,
      line,
      firstNonSpaceCol(line),
      file,
    );
  }
}

function tryDefineEqu(
  symbols: Map<string, number>,
  pending: PendingEqu[],
  name: string,
  expr: string,
  pc: number,
  lastLabel: string,
  orig: number,
  line: string,
  file?: string,
): void {
  ensureSymbolFree(symbols, pending, name, orig, line, file);
  try {
    symbols.set(name.toUpperCase(), evalExpr(expr, symbols, pc, lastLabel));
  } catch (e) {
    if (isUnknownSymbolErr(e)) {
      pending.push({ name, expr, pc, lastLabel, orig, line, file });
    } else {
      throw e;
    }
  }
}

function resolvePendingEqus(
  symbols: Map<string, number>,
  pending: PendingEqu[],
): void {
  while (pending.length > 0) {
    let progress = false;
    const next: PendingEqu[] = [];
    for (const p of pending) {
      try {
        symbols.set(
          p.name.toUpperCase(),
          evalExpr(p.expr, symbols, p.pc, p.lastLabel),
        );
        progress = true;
      } catch (e) {
        if (isUnknownSymbolErr(e)) {
          next.push(p);
        } else {
          throw new AsmError(
            (e as Error).message,
            p.orig,
            p.line,
            firstNonSpaceCol(p.line),
            p.file,
          );
        }
      }
    }
    if (!progress) {
      const p = next[0];
      try {
        evalExpr(p.expr, symbols, p.pc, p.lastLabel);
      } catch (e) {
        throw new AsmError(
          (e as Error).message,
          p.orig,
          p.line,
          firstNonSpaceCol(p.line),
          p.file,
        );
      }
      return;
    }
    pending.length = 0;
    pending.push(...next);
  }
}

function collectSymbols(pp: PPLine[]): Map<string, number> {
  let symbols = new Map<string, number>();
  const pending: PendingEqu[] = [];
  let pc = 0;
  let lastLabel = "";
  let ended = false;
  for (let idx = 0; idx < pp.length && !ended; idx++) {
    let { text: line, orig, file, src = line } = pp[idx];
    try {
      for (const stmt of splitStatements(
        line,
        src === line ? undefined : Infinity,
      )) {
        let parts = parseLine(stmt);
        if (parts.label) {
          let labelName = parts.label;
          if (labelName.startsWith("@") || labelName.startsWith(".")) {
            if (!lastLabel)
              throw new Error(
                `local label without preceding normal label: ${labelName}`,
              );
            labelName = lastLabel + labelName;
          } else if (!parts.isEqu) {
            lastLabel = parts.label;
          }
          if (parts.isEqu) {
            tryDefineEqu(
              symbols,
              pending,
              labelName,
              parts.operands[0],
              pc,
              lastLabel,
              orig,
              src,
              file,
            );
            continue;
          }
          ensureSymbolFree(symbols, pending, labelName, orig, src, file);
          symbols.set(labelName.toUpperCase(), pc);
        }
        if (!parts.mnemonic) continue;
        let m = parts.mnemonic.toUpperCase();
        if (m === "EQU") continue;
        if (m === "ORG") {
          pc = evalExpr(parts.operands[0], symbols, pc, lastLabel);
          continue;
        }
        if (m === "SECTION") continue;
        if (m === "END") {
          ended = true;
          break;
        }
        if (m === "DB") {
          pc += countDb(parts.operands);
          continue;
        }
        if (m === "DW") {
          pc += parts.operands.length * 2;
          continue;
        }
        if (m === "DS" || m === "ALIGN") {
          pc += countDs(m, parts.operands, symbols, pc, lastLabel);
          continue;
        }
        pc += instrSize(m);
      }
    } catch (e) {
      if (e instanceof AsmError) throw e;
      throw new AsmError(
        (e as Error).message,
        orig,
        src,
        firstNonSpaceCol(src),
        file,
      );
    }
  }
  resolvePendingEqus(symbols, pending);
  return symbols;
}

export function symbolTable(source: string, opts?: AsmOptions): string {
  let symbols = collectSymbols(preprocess(source, opts));
  let out: string[] = [];
  let sorted = [...symbols.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (let [name, val] of sorted) {
    out.push(`${name.padEnd(24)} ${hex4(val)}`);
  }
  return out.join("\n");
}

export function sectionMap(sections: Section[]): string {
  let out: string[] = [];
  let total = 0;
  let sorted = [...sections].sort((a, b) => a.start - b.start);
  for (const s of sorted) {
    let line = `${hex4(s.start)}-${hex4(s.end)}  ${String(s.data.length).padStart(5)} bytes`;
    if (s.name) line += `  ${s.name}`;
    out.push(line);
    total += s.data.length;
  }
  out.push("");
  out.push(
    `Total: ${total} bytes in ${sections.length} section${sections.length === 1 ? "" : "s"}`,
  );
  return out.join("\n");
}

export interface LineInfo {
  orig: number;
  file?: string;
  prefix: string;
  display: string;
  addr?: number;
  bytes: number[];
}

export function lineInfo(source: string, opts?: AsmOptions): LineInfo[] {
  let pp = preprocess(source, opts);
  let symbols = collectSymbols(pp);

  let out: LineInfo[] = [];
  let pc = 0;
  let lastLabel = "";
  let done = false;

  for (let idx = 0; idx < pp.length; idx++) {
    let { text: line, orig, file, src = line } = pp[idx];
    if (done) {
      out.push({ orig, file, prefix: "", display: src, bytes: [] });
      continue;
    }

    try {
      const statements = splitStatements(
        line,
        src === line ? undefined : Infinity,
      );
      for (let si = 0; si < statements.length; si++) {
        const stmt = statements[si];
        const display = si === 0 ? src : "";
        let parts = parseLine(stmt);

        if (
          parts.label &&
          !parts.label.startsWith("@") &&
          !parts.label.startsWith(".") &&
          !parts.isEqu
        ) {
          lastLabel = parts.label;
        }

        if (parts.isEqu) {
          let val = evalExpr(parts.operands[0], symbols, pc, lastLabel);
          out.push({ orig, file, prefix: "=" + hex4(val), display, bytes: [] });
          continue;
        }

        if (!parts.mnemonic) {
          if (parts.label) {
            out.push({
              orig,
              file,
              prefix: hex4(pc) + ":",
              display,
              addr: pc,
              bytes: [],
            });
          } else if (si === 0) {
            out.push({ orig, file, prefix: "", display, bytes: [] });
          }
          continue;
        }

        let m = parts.mnemonic.toUpperCase();

        if (m === "ORG") {
          pc = evalExpr(parts.operands[0], symbols, pc, lastLabel);
          out.push({
            orig,
            file,
            prefix: hex4(pc) + ":",
            display,
            addr: pc,
            bytes: [],
          });
          continue;
        }

        if (m === "SECTION") {
          out.push({ orig, file, prefix: "", display, bytes: [] });
          continue;
        }

        if (m === "END") {
          out.push({ orig, file, prefix: "", display, bytes: [] });
          done = true;
          break;
        }

        if (m === "DS" || m === "ALIGN") {
          const n = countDs(m, parts.operands, symbols, pc, lastLabel);
          out.push({
            orig,
            file,
            prefix: hex4(pc) + ":",
            display,
            addr: pc,
            bytes: [],
          });
          pc += n;
          continue;
        }

        let bytes =
          m === "DB"
            ? dbBytes(parts.operands, symbols, pc, lastLabel)
            : m === "DW"
              ? dwBytes(parts.operands, symbols, pc, lastLabel)
              : encode(m, parts.operands, symbols, pc, lastLabel);

        for (let i = 0; i < bytes.length; i += 4) {
          let chunk = bytes.slice(i, i + 4);
          let prefix = hex4(pc + i) + ": " + chunk.map(hex2).join(" ");
          out.push({
            orig,
            file,
            prefix,
            display: i === 0 ? display : "",
            addr: pc + i,
            bytes: chunk,
          });
        }
        if (bytes.length === 0) {
          out.push({
            orig,
            file,
            prefix: hex4(pc) + ":",
            display,
            addr: pc,
            bytes: [],
          });
        }
        pc += bytes.length;
      }
    } catch (e) {
      if (e instanceof AsmError) throw e;
      throw new AsmError(
        (e as Error).message,
        orig,
        src,
        firstNonSpaceCol(src),
        file,
      );
    }
  }

  return out;
}

export function listing(source: string, opts?: AsmOptions): string {
  return lineInfo(source, opts)
    .map((r) => fmtLst(r.prefix, r.display))
    .join("\n");
}

export type ListingArgType =
  "reg" | "regpair" | "imm8" | "imm16" | "addr16" | "port8" | "rst" | "name";

export interface ListingArg {
  text: string;
  type: ListingArgType;
  value?: number;
}

export interface ListingPart {
  text: string;
  bytes: string[];
  values: number[];
  chars: string[];
}

export type ListingData =
  | { kind: "db"; parts: ListingPart[] }
  | { kind: "dw"; parts: ListingPart[] }
  | { kind: "ds"; size: number; fill?: number };

export interface ListingLine {
  line: number;
  addr?: string;
  length?: number;
  bytes?: string[];
  chars?: string[];
  label?: string;
  op?: string;
  arg1?: ListingArg;
  arg2?: ListingArg;
  data?: ListingData;
  comment?: string;
}

function charOf(b: number): string {
  return b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".";
}

function charsOf(bytes: number[]): string[] {
  return bytes.map(charOf);
}

function argType(m: string, idx: number): ListingArgType {
  if (m === "MOV") return "reg";
  if (m === "MVI") return idx === 0 ? "reg" : "imm8";
  if (m === "INR" || m === "DCR") return "reg";
  if (m in ALU_REG) return "reg";
  if (m in ALU_IMM) return "imm8";
  if (m in ADDR16) return "addr16";
  if (m === "LXI") return idx === 0 ? "regpair" : "imm16";
  if (m === "DAD" || m === "INX" || m === "DCX") return "regpair";
  if (m === "PUSH" || m === "POP") return "regpair";
  if (m === "LDAX" || m === "STAX") return "regpair";
  if (m === "IN" || m === "OUT") return "port8";
  if (m === "RST") return "rst";
  if (m === "ORG" || m === "EQU") return "imm16";
  if (m === "SECTION") return "name";
  return "imm16";
}

function buildArg(
  m: string,
  idx: number,
  text: string,
  symbols: Map<string, number>,
  pc: number,
  lastLabel: string,
): ListingArg {
  const type = argType(m, idx);
  const arg: ListingArg = { text, type };
  if (type === "reg") {
    arg.value = REG8[text.toUpperCase()];
  } else if (type === "regpair") {
    const up = text.toUpperCase();
    arg.value = up === "PSW" ? 3 : (REG_PAIR[up] ?? REG_PAIR_PUSH[up]);
  } else if (type !== "name") {
    const v = evalExpr(text, symbols, pc, lastLabel);
    const mask = type === "imm16" || type === "addr16" ? 0xffff : 0xff;
    arg.value = v & mask;
  }
  return arg;
}

function dbPart(
  text: string,
  symbols: Map<string, number>,
  pc: number,
  lastLabel: string,
): ListingPart {
  const quoted =
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2);
  const bytes: number[] = [];
  if (quoted) {
    for (const b of decodeString(text)) bytes.push(b);
  } else {
    bytes.push(evalExpr(text, symbols, pc, lastLabel) & 0xff);
  }
  return {
    text,
    bytes: bytes.map(hex2),
    values: bytes.slice(),
    chars: bytes.map(charOf),
  };
}

function dwPart(
  text: string,
  symbols: Map<string, number>,
  pc: number,
  lastLabel: string,
): ListingPart {
  const v = evalExpr(text, symbols, pc, lastLabel) & 0xffff;
  const lo = v & 0xff;
  const hi = (v >> 8) & 0xff;
  return {
    text,
    bytes: [hex2(lo), hex2(hi)],
    values: [v],
    chars: [charOf(lo), charOf(hi)],
  };
}

function dsData(
  m: string,
  operands: string[],
  symbols: Map<string, number>,
  pc: number,
  lastLabel: string,
): { kind: "ds"; size: number; fill?: number } {
  const { fill } = parseDs(m, operands);
  const out: { kind: "ds"; size: number; fill?: number } = {
    kind: "ds",
    size: countDs(m, operands, symbols, pc, lastLabel),
  };
  if (fill !== undefined) {
    out.fill = evalExpr(fill, symbols, pc, lastLabel) & 0xff;
  }
  return out;
}

function extractComment(line: string): string | undefined {
  let inQ = false;
  let qc = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === qc) inQ = false;
    } else if (c === '"' || c === "'") {
      inQ = true;
      qc = c;
    } else if (c === ";") return line.slice(i).trimEnd();
  }
  return undefined;
}

const DATA_DIRECTIVES = new Set(["DB", "DW", "DS"]);

export function lineJson(source: string, opts?: AsmOptions): ListingLine[] {
  const pp = preprocess(source, opts);
  const symbols = collectSymbols(pp);
  const out: ListingLine[] = [];
  let pc = 0;
  let lastLabel = "";
  let done = false;

  for (let idx = 0; idx < pp.length && !done; idx++) {
    const { text: line, orig, file, src = line } = pp[idx];
    try {
      const statements = splitStatements(
        line,
        src === line ? undefined : Infinity,
      );
      for (let si = 0; si < statements.length; si++) {
        const stmt = statements[si];
        const parts = parseLine(stmt);
        const comment =
          si === statements.length - 1 ? extractComment(src) : undefined;

        if (
          parts.label &&
          !parts.label.startsWith("@") &&
          !parts.label.startsWith(".") &&
          !parts.isEqu
        ) {
          lastLabel = parts.label;
        }

        const entry: ListingLine = { line: orig };
        if (parts.label) entry.label = parts.label;

        if (parts.isEqu) {
          const val = evalExpr(parts.operands[0], symbols, pc, lastLabel);
          entry.op = "equ";
          entry.arg1 = {
            text: parts.operands[0],
            type: "imm16",
            value: val & 0xffff,
          };
          entry.addr = hex4(val);
          if (comment) entry.comment = comment;
          out.push(entry);
          continue;
        }

        if (!parts.mnemonic) {
          if (parts.label) entry.addr = hex4(pc);
          if (comment) entry.comment = comment;
          if (parts.label || comment) out.push(entry);
          continue;
        }

        const m = parts.mnemonic.toUpperCase();
        entry.op = parts.mnemonic.toLowerCase();

        if (m === "ORG") {
          pc = evalExpr(parts.operands[0], symbols, pc, lastLabel);
          entry.addr = hex4(pc);
          if (parts.operands[0]) {
            entry.arg1 = buildArg(
              m,
              0,
              parts.operands[0],
              symbols,
              pc,
              lastLabel,
            );
          }
          if (comment) entry.comment = comment;
          out.push(entry);
          continue;
        }

        if (m === "SECTION") {
          if (parts.operands[0]) {
            entry.arg1 = buildArg(
              m,
              0,
              parts.operands[0],
              symbols,
              pc,
              lastLabel,
            );
          }
          if (comment) entry.comment = comment;
          out.push(entry);
          continue;
        }

        if (m === "END") {
          if (comment) entry.comment = comment;
          out.push(entry);
          done = true;
          break;
        }

        entry.addr = hex4(pc);

        if (m === "DS" || m === "ALIGN") {
          const data = dsData(m, parts.operands, symbols, pc, lastLabel);
          entry.length = data.size;
          entry.data = data;
          if (comment) entry.comment = comment;
          out.push(entry);
          pc += data.size;
          continue;
        }

        const bytes =
          m === "DB"
            ? dbBytes(parts.operands, symbols, pc, lastLabel)
            : m === "DW"
              ? dwBytes(parts.operands, symbols, pc, lastLabel)
              : encode(m, parts.operands, symbols, pc, lastLabel);

        if (bytes.length) {
          entry.length = bytes.length;
          entry.bytes = bytes.map(hex2);
          entry.chars = charsOf(bytes);
        }

        if (m === "DB") {
          const dbParts: ListingPart[] = [];
          let addr = pc;
          for (const t of parts.operands) {
            const part = dbPart(t, symbols, addr, lastLabel);
            dbParts.push(part);
            addr += part.values.length;
          }
          entry.data = { kind: "db", parts: dbParts };
        } else if (m === "DW") {
          entry.data = {
            kind: "dw",
            parts: parts.operands.map((t, i) =>
              dwPart(t, symbols, pc + i * 2, lastLabel),
            ),
          };
        } else {
          if (parts.operands[0]) {
            entry.arg1 = buildArg(
              m,
              0,
              parts.operands[0],
              symbols,
              pc,
              lastLabel,
            );
          }
          if (parts.operands[1]) {
            entry.arg2 = buildArg(
              m,
              1,
              parts.operands[1],
              symbols,
              pc,
              lastLabel,
            );
          }
        }
        if (comment) entry.comment = comment;

        out.push(entry);
        pc += bytes.length;
      }
    } catch (e) {
      if (e instanceof AsmError) throw e;
      throw new AsmError(
        (e as Error).message,
        orig,
        src,
        firstNonSpaceCol(src),
        file,
      );
    }
  }

  return out;
}

export interface SectionJson {
  start: string;
  end: string;
  size: number;
  name?: string;
}

export interface MapJson {
  sections: SectionJson[];
  total: number;
}

export interface AsmJson {
  version: 2;
  code: ListingLine[];
  symbols: Record<string, string>;
  map: MapJson;
}

export function symbolsJson(
  source: string,
  opts?: AsmOptions,
): Record<string, string> {
  const symbols = collectSymbols(preprocess(source, opts));
  const sorted = [...symbols.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  const out: Record<string, string> = {};
  for (const [name, val] of sorted) {
    out[name] = hex4(val);
  }
  return out;
}

export function sectionMapJson(sections: Section[]): MapJson {
  const sorted = [...sections].sort((a, b) => a.start - b.start);
  let total = 0;
  const out: SectionJson[] = [];
  for (const s of sorted) {
    total += s.data.length;
    const entry: SectionJson = {
      start: hex4(s.start),
      end: hex4(s.end),
      size: s.data.length,
    };
    if (s.name) entry.name = s.name;
    out.push(entry);
  }
  return { sections: out, total };
}

export function asmJson(
  source: string,
  sections: Section[],
  opts?: AsmOptions,
): AsmJson {
  return {
    version: 2,
    code: lineJson(source, opts),
    symbols: symbolsJson(source, opts),
    map: sectionMapJson(sections),
  };
}

function flag(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i == -1) return false;
  args.splice(i, 1);
  return true;
}

function arg<T>(
  args: string[],
  name: string,
  defaultValue?: string,
  matcher?: RegExp,
  convertor?: (value: string) => T,
): string | T | undefined {
  const convert = (v: string) => (convertor ? convertor(v) : v);
  const i = args.indexOf(name);
  if (i == -1) return undefined;
  if (i + 1 >= args.length || (matcher && !matcher.test(args[i + 1]))) {
    args.splice(i, 1);
    return defaultValue ? convert(defaultValue) : defaultValue;
  }
  const value = args[i + 1];
  args.splice(i, 2);
  return convert(value);
}

// Radio-86RK tape-file checksum. Every byte except the last contributes
// to both halves of the 16-bit sum (low += b, high += b + carry); the
// last byte adds to the low half only, discarding any carry.
export function rk86CheckSum(v: ArrayLike<number>): number {
  let sum = 0;
  let j = 0;
  while (j < v.length - 1) {
    const c = v[j];
    sum = (sum + c + (c << 8)) & 0xffff;
    j += 1;
  }
  const sumH = sum & 0xff00;
  const sumL = sum & 0xff;
  return sumH | ((sumL + v[j]) & 0xff);
}

export type RkFormat = "bin" | "rk" | "rkr" | "pki" | "gam";

const RK_FORMATS: readonly RkFormat[] = ["bin", "rk", "rkr", "pki", "gam"];

// Wrap a payload in a Radio-86RK tape-file envelope.
//   bin       -> payload unchanged
//   rk, rkr   -> [start_hi, start_lo, end_hi, end_lo] + payload
//                + trailerPadding zero bytes + [E6, cs_hi, cs_lo]
//   pki, gam  -> [E6] ++ rk layout (leading sync byte added)
// Addresses are big-endian and `end` is inclusive. Checksum is rk86CheckSum
// and covers only the payload (padding and sync bytes are not included).
export function wrapRk86File(
  payload: Uint8Array,
  start: number,
  end: number,
  format: RkFormat,
  trailerPadding = 0,
): Uint8Array {
  if (format === "bin") return payload;
  const hasSync = format === "pki" || format === "gam";
  const out = new Uint8Array(
    (hasSync ? 5 : 4) + payload.length + trailerPadding + 3,
  );
  let o = 0;
  if (hasSync) out[o++] = 0xe6;
  out[o++] = (start >> 8) & 0xff;
  out[o++] = start & 0xff;
  out[o++] = (end >> 8) & 0xff;
  out[o++] = end & 0xff;
  out.set(payload, o);
  o += payload.length + trailerPadding;
  const checksum = rk86CheckSum(payload);
  out[o++] = 0xe6;
  out[o++] = (checksum >> 8) & 0xff;
  out[o++] = checksum & 0xff;
  return out;
}

// CLI driver
export function cli() {
  const args = process.argv.slice(2);

  if (flag(args, "-v") || flag(args, "--version")) {
    let dir = dirname(import.meta.filename);
    for (let i = 0; i < 2; i++) {
      try {
        const pkg = JSON.parse(
          readFileSync(join(dir, "package.json"), "utf-8"),
        );
        console.log(pkg.version);
        return;
      } catch {
        dir = dirname(dir);
      }
    }
    return;
  }

  if (flag(args, "-h") || flag(args, "--help")) {
    console.log(`asm8080 - Intel 8080 two-pass assembler

Usage: asm8080 <source.asm> [more.asm ...] [options]

Multiple input files are concatenated in argument order as if they were
one file; the first filename determines the output <base> name.

Options:
  --split           write each section as <base>-<name>.bin (or
                    <base>-XXXX-XXXX.bin); if there is only one section,
                    write <base>.<format>
  --format <ext>    output format for the single-file case: bin (default),
                    rk, rkr, pki, gam. Non-bin formats wrap the payload in
                    the Radio-86RK tape-file envelope:
                      rk, rkr   = [start_hi start_lo end_hi end_lo]
                                  + payload + [E6 cs_hi cs_lo]
                      pki, gam  = E6 + rk layout
                    Addresses are big-endian (end inclusive); cs uses the
                    RK86 tape checksum. Using a non-bin format together
                    with --split and multiple sections is an error.
  --trailer-padding [N]
                    inject N zero bytes between the payload and the
                    [E6 cs_hi cs_lo] trailer of a tape-file envelope
                    (rk/rkr/pki/gam). N defaults to 2 when the flag is
                    given without a number. Ignored for --format bin.
                    Padding is not included in the checksum.
  -l                generate listing (.lst), symbol table (.sym), section
                    map (.map), and structured listing (.json) files
  -o <dir>          output directory (default: current directory)
  -v                show version
  -h                show this help`);
    return;
  }

  let outDir = (arg(args, "-o") as string) ?? ".";
  mkdirSync(outDir, { recursive: true });

  let split = flag(args, "--split");
  let lst = flag(args, "-l");
  const rawFormat = arg(args, "--format") as string | undefined;
  const format = (rawFormat ?? "bin").toLowerCase() as RkFormat;
  if (!RK_FORMATS.includes(format)) {
    console.error(
      `unknown --format: ${rawFormat}; expected one of ${RK_FORMATS.join(", ")}`,
    );
    process.exit(1);
  }
  const rawPadding = arg(args, "--trailer-padding", "2", /^\d+$/) as
    string | undefined;
  const trailerPadding = rawPadding === undefined ? 0 : Number(rawPadding);

  const files = args;
  if (files.length === 0) {
    console.error(
      "Usage: asm8080 <source.asm> [more.asm ...] [--split] [--format <ext>] [-l] [-o <dir>]",
    );
    process.exit(1);
  }
  const file = files[0];

  const source = files.map((f) => readFileSync(f, "utf-8")).join("\n");

  const readInclude = (path: string, fromFile?: string): IncludeResult => {
    const baseDir = fromFile ? dirname(fromFile) : process.cwd();
    const resolved = isAbsolute(path) ? path : resolve(baseDir, path);
    const src = readFileSync(resolved, "utf-8");
    return { source: src, resolvedFile: resolved };
  };
  const opts: AsmOptions = { file: resolve(file), readInclude };

  let sections: Section[];
  try {
    sections = asm(source, opts);
  } catch (e) {
    if (e instanceof AsmError) {
      printAsmError(file, e);
      process.exit(1);
    }
    throw e;
  }

  for (const s of sections) {
    console.log(`${hex4(s.start)}-${hex4(s.end)}  ${s.data.length} bytes`);
  }

  let base = basename(file).replace(/\.[^.]+$/, "");

  const willEmitMultiple = split && sections.length > 1;
  if (format !== "bin" && willEmitMultiple) {
    console.error(
      `--format=${format} produces a single file; remove --split or reduce to one section`,
    );
    process.exit(1);
  }

  if (split && sections.length === 1) {
    const s = sections[0];
    const wrapped = wrapRk86File(
      new Uint8Array(s.data),
      s.start,
      s.end,
      format,
      trailerPadding,
    );
    const path = join(outDir, `${base}.${format}`);
    writeFileSync(path, wrapped);
    console.log(path);
  } else if (split) {
    for (const s of sections) {
      let suffix = s.name ?? `${hex4(s.start)}-${hex4(s.end)}`;
      let path = join(outDir, `${base}-${suffix}.bin`);
      writeFileSync(path, new Uint8Array(s.data));
      console.log(path);
    }
  } else if (sections.length > 0) {
    const sorted = [...sections].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].start <= sorted[i - 1].end) {
        console.error(
          `${file}: error: sections overlap: ` +
            `${hex4(sorted[i - 1].start)}-${hex4(sorted[i - 1].end)} and ` +
            `${hex4(sorted[i].start)}-${hex4(sorted[i].end)}`,
        );
        process.exit(1);
      }
    }
    const firstStart = sorted[0].start;
    const maxEnd = sorted[sorted.length - 1].end;
    // For .bin, preserve legacy "load at address 0" layout (leading
    // zero-fill). For tape formats, pack tight from firstStart..maxEnd
    // so an `org 3000h` program doesn't carry 12 KB of leading zeros.
    const bufOrigin = format === "bin" ? 0 : firstStart;
    const buf = new Uint8Array(maxEnd - bufOrigin + 1);
    for (const s of sections) buf.set(s.data, s.start - bufOrigin);
    const wrapped = wrapRk86File(
      buf,
      firstStart,
      maxEnd,
      format,
      trailerPadding,
    );
    const path = join(outDir, `${base}.${format}`);
    writeFileSync(path, wrapped);
    console.log(path);
  }

  if (lst) {
    let base = basename(file).replace(/\.[^.]+$/, "");
    let lstPath = join(outDir, base + ".lst");
    let symPath = join(outDir, base + ".sym");
    let mapPath = join(outDir, base + ".map");
    let jsonPath = join(outDir, base + ".json");
    try {
      writeFileSync(lstPath, listing(source, opts) + "\n");
      writeFileSync(symPath, symbolTable(source, opts) + "\n");
      writeFileSync(mapPath, sectionMap(sections) + "\n");
      writeFileSync(
        jsonPath,
        JSON.stringify(asmJson(source, sections, opts), null, 2) + "\n",
      );
    } catch (e) {
      if (e instanceof AsmError) {
        printAsmError(file, e);
        process.exit(1);
      }
      throw e;
    }
    console.log(lstPath);
    console.log(symPath);
    console.log(mapPath);
    console.log(jsonPath);
  }
}

function printAsmError(file: string, e: AsmError) {
  const where = e.file ?? file;
  console.error(`${where}:${e.line}:${e.column}: error: ${e.message}`);
  console.error(`  ${e.source}`);
  const caretPad = " ".repeat(e.column - 1);
  console.error(`  ${caretPad}^`);
}

if (import.meta.main) {
  cli();
}
