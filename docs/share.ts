// Forum sharing: a phpBB post with the source in [code] blocks and a link
// that runs the assembled program in the emulator at rk86.ru.

// Run links always point at the public emulator, even from a local or
// embedded playground, because they are meant to be posted elsewhere.
export const RUN_LINK_BASE = "https://rk86.ru/";

// rk86.ru is served by GitHub Pages, which answers 414 (URI Too Long) once
// the request line reaches 8 KB. Browsers accept far longer addresses
// (Chrome up to 2 MB), so the server is the real limit. Keep a margin.
export const MAX_RUN_LINK_LENGTH = 8000;

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// `?run=data:;name=<file>;base64,<bytes>` makes the emulator load and start
// the tape file with no server involved.
export function runLink(
  rk: Uint8Array,
  filename: string,
  base = RUN_LINK_BASE,
): string {
  return `${base}?run=data:;name=${encodeURIComponent(filename)};base64,${base64url(rk)}`;
}

export interface SourceFile {
  filename: string;
  source: string;
}

// One [code] block per file. With several files (includes), each block gets
// its file name in bold above it, since phpBB has no captions for [code].
export function bbcodeSources(files: readonly SourceFile[]): string {
  const block = (f: SourceFile) =>
    `[code]${f.source.replace(/\s+$/, "")}[/code]`;
  if (files.length === 1) return block(files[0]);
  return files.map((f) => `[b]${f.filename}[/b]\n${block(f)}`).join("\n\n");
}

// The whole post: the run link titled with the main file's name, then the
// source. Without a link (assembly failed or too long) only the source.
export function bbcodePost(
  link: string | null,
  linkText: string,
  code: string,
): string {
  return link ? `[url=${link}]${linkText}[/url]\n\n${code}` : code;
}
