import { describe, expect, test } from "bun:test";
import {
  asm,
  AsmError,
  lineInfo,
  lineJson,
  listing,
  symbolTable,
  type AsmOptions,
} from "../asm8";

function bytes(source: string, opts?: AsmOptions): number[] {
  return asm(`org 0\n${source}`, opts)[0].data;
}

function error(source: string, opts?: AsmOptions): AsmError {
  try {
    asm(source, opts);
  } catch (e) {
    expect(e).toBeInstanceOf(AsmError);
    return e as AsmError;
  }
  throw new Error("expected an error");
}

function files(table: Record<string, string>): AsmOptions {
  return {
    file: "main.asm",
    readInclude: (path) => ({ source: table[path], resolvedFile: path }),
  };
}

describe("#define", () => {
  test("object-like macro", () => {
    expect(bytes("#define FOO 5 ; comment\nmvi a, FOO")).toEqual([0x3e, 5]);
  });

  test("pretty-8080 example: nested function-like macros", () => {
    const source = [
      "#define BDOS(fn) mvi c, fn \\ call bdos",
      "#define WRITESTR(str) lxi d, str \\ BDOS(9)",
      "bdos equ 5",
      "WRITESTR(1234h)",
    ].join("\n");
    expect(bytes(source)).toEqual([0x11, 0x34, 0x12, 0x0e, 9, 0xcd, 5, 0]);
  });

  test("pretty-8080 ALIGN macro", () => {
    const sections = asm(
      "#define ALIGN(N) .org ($ + ((N)-1) & ~((N)-1))\norg 100h\nnop\nALIGN(16)\nhlt",
    );
    expect(sections.map((s) => s.start)).toEqual([0x100, 0x110]);
  });

  test("names are case-sensitive and match whole words", () => {
    expect(bytes("#define N 5\nn equ 1\nNN equ 2\ndb N, n, NN")).toEqual([
      5, 1, 2,
    ]);
  });

  test("strings, comments, numbers and local labels are untouched", () => {
    const source = `#define A1 9
#define h 9
#define loop 9
x:
@loop: db "A1", 'h', 0A1h ; A1(
dw @loop`;
    expect(bytes(source)).toEqual([0x41, 0x31, 0x68, 0xa1, 0, 0]);
  });

  test("parameters are not replaced inside strings in the body", () => {
    expect(bytes("#define M(a) db 'a', a\nM(1)")).toEqual([0x61, 1]);
  });

  test("arguments may hold commas in parentheses and quotes", () => {
    const source = `#define ID(x) x
#define TWO(a, b) db a, b
TWO(',', ")")
TWO((1+2)*2, ID(ID(4)))`;
    expect(bytes(source)).toEqual([0x2c, 0x29, 6, 4]);
  });

  test("space before the parenthesis: a body when defining, a call when used", () => {
    expect(bytes("#define V (1+2)\n#define F(x) x\ndb V*2, F (7)")).toEqual([
      6, 7,
    ]);
  });

  test("function-like name without parentheses is left alone", () => {
    expect(bytes("#define F(x) x\nF: db F(3)\ndw F")).toEqual([3, 0, 0]);
  });

  test("zero parameters and empty arguments", () => {
    expect(
      bytes("#define STOP() hlt\n#define OP(x) nop x\nSTOP()\nOP()"),
    ).toEqual([0x76, 0]);
  });

  test("substitution is textual", () => {
    expect(bytes("#define N 2+3\ndb N*2")).toEqual([8]);
  });

  test("self and mutual recursion terminate", () => {
    expect(bytes("X equ 1\n#define X X+1\ndb X")).toEqual([2]);
    expect(bytes("A equ 1\n#define A B+1\n#define B A+1\ndb A")).toEqual([3]);
  });

  test("runaway expansion is an error", () => {
    const lines = ["#define M0 nop nop nop nop"];
    for (let i = 1; i < 30; i++)
      lines.push(`#define M${i} M${i - 1} M${i - 1}`);
    expect(error([...lines, "M29"].join("\n")).message).toContain("too long");
  });

  test("macros that expand to nothing can be joined", () => {
    const source = `#define LOG(x)
LOG(1)
LOG(1) \\ nop \\ LOG(2) \\ hlt \\ LOG(3)
db '\\\\', " \\\\ "`;
    expect(bytes(source)).toEqual([0, 0x76, 0x5c, 0x20, 0x5c, 0x20]);
  });

  test("expanded lines may exceed the statement limit", () => {
    const source =
      "#define N4 nop \\ nop \\ nop \\ nop\n#define N16 N4 \\ N4 \\ N4 \\ N4\nN16";
    expect(bytes(source)).toEqual(new Array(16).fill(0));
  });

  test("macros may expand to other directives", () => {
    const source = `#define EQUAL ==
#define LEAVE .return
#define SAVED b, h
f .proc SAVED
cpi 1
.if EQUAL
LEAVE
.endif
.endp`;
    const plain = source
      .replace(/^#.*\n/gm, "")
      .replace("EQUAL", "==")
      .replace("LEAVE", ".return")
      .replace("SAVED", "b, h");
    expect(bytes(source)).toEqual(bytes(plain));
  });

  test("#undef and redefinition", () => {
    expect(
      bytes("#define N 1\n#define N 1\ndb N\n#undef N\n#define N 2\ndb N"),
    ).toEqual([1, 2]);
    expect(error("#define N 1\n#define N 2").message).toContain(
      "already defined",
    );
  });

  test("invalid definitions and calls", () => {
    expect(error("#define").message).toContain("invalid #define");
    expect(error("#define 1X 2").message).toContain("invalid #define");
    expect(error("#define F(a,) a").message).toContain("invalid parameter");
    expect(error("#define F(a,a) a").message).toContain("duplicate parameter");
    expect(error("#define F nop \\").message).toContain("one line");
    expect(error("#define F(a) a\nF(1,2)").message).toContain(
      "expects 1 argument(s), got 2",
    );
    expect(error("#define F(a) a\nF(1").message).toContain('missing ")"');
  });
});

describe("#ifdef", () => {
  const pick = (defs: string) =>
    bytes(`${defs}
#ifdef A
  db 1
  #ifdef B
    db 2
  #else
    db 3
  #endif
#else
  db 4
  #ifndef B
    db 5
  #else
    db 6
  #endif
#endif
db 7`);

  test("branches nest", () => {
    expect(pick("")).toEqual([4, 5, 7]);
    expect(pick("#define A")).toEqual([1, 3, 7]);
    expect(pick("#define B")).toEqual([4, 6, 7]);
    expect(pick("#define A\n#define B")).toEqual([1, 2, 7]);
  });

  test("skipped code is not processed at all", () => {
    const source = `#ifdef NOPE
garbage !!!
include "missing.inc"
.if Z
#define N 1
#endif
#ifndef N
nop
#endif`;
    expect(bytes(source)).toEqual([0]);
  });

  test("works alongside run-time .if", () => {
    expect(
      bytes("#define A\nx:\n.if Z\n#ifdef A\nhlt\n#else\nnop\n#endif\n.endif"),
    ).toEqual([0xc2, 4, 0, 0x76]);
  });

  test("structure errors", () => {
    expect(error("#ifdef A\nnop")).toMatchObject({
      message: "#ifdef without #endif",
      line: 1,
    });
    expect(error("#else").message).toBe("#else without #ifdef");
    expect(error("#endif").message).toBe("#endif without #ifdef");
    expect(error("#ifdef A\n#else\n#else\n#endif").message).toBe(
      "duplicate #else",
    );
    expect(error("#ifdef").message).toContain("requires a single name");
    expect(error("#if 1\n#endif").message).toContain("not supported");
  });
});

describe("macros and includes", () => {
  test("macros cross file boundaries and guards work", () => {
    const opts = files({
      "defs.inc":
        "#ifndef DEFS\n#define DEFS\nfoo equ BASE+1\n#define TWICE(x) x*2\n#endif",
    });
    const source = `#define BASE 4
#define DEFS_FILE "defs.inc"
include DEFS_FILE
include "defs.inc"
db TWICE(foo)`;
    expect(bytes(source, opts)).toEqual([10]);
  });

  test("#ifdef must be closed in its own file", () => {
    const e = error('include "a.inc"\n#endif', files({ "a.inc": "#ifdef A" }));
    expect(e).toMatchObject({ file: "a.inc", line: 1 });
  });
});

describe("macros in listings and errors", () => {
  const source = `#define TWO(x) mvi a, x \\ mvi b, x
#ifdef NOPE
  skipped
#endif
 org 0
v: TWO(5) ; both`;

  test("errors report the line as written", () => {
    const text = "  TWO(nope) ; oops";
    expect(error(`#define TWO(x) mvi a, x\norg 0\n${text}`)).toMatchObject({
      line: 3,
      column: 3,
      source: text,
      message: expect.stringContaining("nope"),
    });
  });

  test("listing shows original lines", () => {
    const lst = listing(source);
    for (const line of source.split("\n")) expect(lst).toContain(line);
    const rows = lineInfo(source).filter((r) => r.orig === 6);
    expect(rows.map((r) => r.bytes)).toEqual([
      [0x3e, 5],
      [0x06, 5],
    ]);
    expect(symbolTable(source)).toMatch(/^V\s+0000$/);
  });

  test("json has expanded operands and the original comment", () => {
    const code = lineJson(source).filter((c) => c.line === 6);
    expect(code).toHaveLength(2);
    expect(code[0]).toMatchObject({ label: "v", op: "mvi", addr: "0000" });
    expect(code[1]).toMatchObject({ op: "mvi", comment: "; both" });
    expect(code[1].arg2).toMatchObject({ text: "5", value: 5 });
  });
});
