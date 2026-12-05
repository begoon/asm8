import { describe, expect, test } from "bun:test";
import { base64url, bbcodePost, bbcodeSources, runLink } from "../docs/share";

describe("run link", () => {
  test("base64url has no +, / or padding", () => {
    expect(base64url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe("-_-_");
    expect(base64url(new Uint8Array([1]))).toBe("AQ");
  });

  test("points at rk86.ru with a data URL", () => {
    const link = runLink(new Uint8Array([0, 0, 0, 1, 0xc9]), "my prog.rk");
    expect(link).toBe(
      "https://rk86.ru/?run=data:;name=my%20prog.rk;base64,AAAAAck",
    );
  });
});

describe("bbcode", () => {
  test("single file is one code block without trailing blank lines", () => {
    expect(bbcodeSources([{ filename: "a.asm", source: "nop\n\n" }])).toBe(
      "[code]nop[/code]",
    );
  });

  test("several files get their names in bold", () => {
    expect(
      bbcodeSources([
        { filename: "a.asm", source: "include b.asm\n" },
        { filename: "b.asm", source: "nop\n" },
      ]),
    ).toBe(
      "[b]a.asm[/b]\n[code]include b.asm[/code]\n\n[b]b.asm[/b]\n[code]nop[/code]",
    );
  });

  test("post puts the run link first", () => {
    expect(bbcodePost("https://x/", "a.asm", "[code]nop[/code]")).toBe(
      "[url=https://x/]a.asm[/url]\n\n[code]nop[/code]",
    );
    expect(bbcodePost(null, "a.asm", "[code]nop[/code]")).toBe(
      "[code]nop[/code]",
    );
  });
});
