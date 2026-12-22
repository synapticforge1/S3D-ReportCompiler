// Copyright (c) 2026 Jon Marcum
// SPDX-License-Identifier: MIT
/**
 * The header gate (workspace letter H49): every source committed here says whose it is and under
 * which licence -- tests, scripts and controls as well as what ships, because a clone redistributes
 * all of them. Two comment lines on top; only a `#!` line or an HTML doctype may stand above them.
 *
 * Read: every `.ts` / `.js` / `.html` git tracks, or would track (a new file is caught before its
 * first commit). An exempt file must be described in tests/PROVENANCE.md.
 *
 * Run via:  bun run headers          the check (also a gate of `bun run release`)
 *           bun run headers --fix    add the lines where they are missing, then check
 * Uses only node: builtins, so it also runs on Node.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OWNER = "Copyright (c) 2026 Jon Marcum";
/** A file partly under another licence names both; its own header holds that licence's notice. */
const OTHER_LICENCE: Record<string, string> = {
  "src/report_webp.ts": "MIT AND BSD-3-Clause", // ported in part from libwebp
};
const PROVENANCE = "tests/PROVENANCE.md";
/** Fixtures that must stay byte for byte as they are. */
const isExempt = (path: string): boolean =>
  /^tests\/HTMLFilesToBeCompiled\/[^/]+\.html$/.test(path) ||
  path === "tests/native/gate_post_model.html";

/** The two lines `path` must open with. */
export function headerOf(path: string): string[] {
  const lines = [OWNER, `SPDX-License-Identifier: ${OTHER_LICENCE[path] ?? "MIT"}`];
  return lines.map((l) => (path.endsWith(".html") ? `<!-- ${l} -->` : `// ${l}`));
}

/** How many opening lines may stand above the header. */
const above = (lines: string[]): number => (/^(#!|<!doctype html>$)/i.test(lines[0] ?? "") ? 1 : 0);

export function hasHeader(path: string, text: string): boolean {
  const lines = text.split(/\r?\n/);
  return headerOf(path).every((h, i) => lines[above(lines) + i] === h);
}

/** Check the sources of the git checkout at `root`; with `fix`, add missing headers first. */
export function checkHeaders(root: string, fix = false): { read: number; problems: string[] } {
  const ls = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  if (ls.status !== 0) {
    return { read: 0, problems: [`git ls-files failed: ${ls.stderr || ls.error?.message}`] };
  }
  const files = [...new Set(ls.stdout.split("\0"))].filter(
    (f) => /\.([cm]?[jt]s|html)$/.test(f) && existsSync(join(root, f)),
  );
  const problems: string[] = [];
  const noted = existsSync(join(root, PROVENANCE))
    ? readFileSync(join(root, PROVENANCE), "utf8")
    : "";
  let read = 0;
  for (const f of files) {
    if (isExempt(f)) {
      const folder = f.slice(0, f.lastIndexOf("/") + 1);
      if (!noted.includes(basename(f)) && !noted.includes(`\`${folder.replace(/^tests\//, "")}\``))
        problems.push(`${f}: exempt, but ${PROVENANCE} does not describe it`);
      continue;
    }
    read++;
    const text = readFileSync(join(root, f), "utf8");
    if (hasHeader(f, text)) continue;
    if (fix) {
      const lines = text.split("\n");
      lines.splice(above(lines), 0, ...headerOf(f));
      writeFileSync(join(root, f), lines.join("\n"));
    } else problems.push(`${f}: does not open with ${JSON.stringify(headerOf(f).join(" / "))}`);
  }
  if (read === 0) problems.push("no source file was read: the listing is broken");
  return { read, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--fix")) {
    console.error("usage: bun run headers [--fix]");
    process.exit(2);
  }
  const root = fileURLToPath(new URL("..", import.meta.url));
  if (args.includes("--fix")) checkHeaders(root, true);
  const { read, problems } = checkHeaders(root);
  for (const p of problems) console.error(`❌ headers: ${p}`);
  if (problems.length) {
    console.error("`bun run headers --fix` adds missing lines.");
    process.exit(1);
  }
  console.log(`✅ headers: ${read} sources name their owner and licence`);
}
