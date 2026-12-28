import { describe, expect, test } from "bun:test";
import { asm, AsmError, lineJson, listing, symbolTable } from "../asm8";

describe("align directive", () => {
  test("pads with zeros in the same section", () => {
    const s = asm("org 100h\nnop\nalign 4\nx: hlt\ndw x");
    expect(s).toHaveLength(1);
    expect(s[0].data).toEqual([0, 0, 0, 0, 0x76, 4, 1]);
  });

  test("optional fill, dotted form, expressions and joined statements", () => {
    const s = asm("N equ 2\norg 1\n.align N*2 (0FFh) \\ hlt");
    expect(s[0].data).toEqual([0xff, 0xff, 0xff, 0x76]);
  });

  test("emits nothing when already aligned", () => {
    expect(asm("org 200h\nalign 256\nalign 1\nhlt")[0].data).toEqual([0x76]);
  });

  test("boundary need not be a power of two", () => {
    expect(asm("org 10\nalign 6\nhlt")[0].data).toEqual([0, 0, 0x76]);
  });

  test("a label on the same line is the address before padding", () => {
    expect(symbolTable("org 1\na: align 4\nb: nop")).toMatch(
      /A\s+0001\nB\s+0004/,
    );
  });

  test("a user macro or label named align still works", () => {
    const source = "#define ALIGN(N) align N (1)\norg 3\nALIGN(4)\nhlt";
    expect(asm(source)[0].data).toEqual([1, 0x76]);
    expect(asm("org 0\nalign: jmp align")[0].data).toEqual([0xc3, 0, 0]);
  });

  test("invalid boundaries are errors", () => {
    for (const arg of ["0", "-4", "", "4, 5", "later"]) {
      expect(() => asm(`org 1\nalign ${arg}\nlater: nop`)).toThrow(AsmError);
    }
  });

  test("listing and json", () => {
    const source = "org 1\nalign 4 (7)\nhlt";
    expect(listing(source)).toMatch(/0001:\s+align 4 \(7\)\n0004: 76/);
    expect(lineJson(source)[1]).toMatchObject({
      op: "align",
      addr: "0001",
      length: 3,
      data: { kind: "ds", size: 3, fill: 7 },
    });
  });
});
