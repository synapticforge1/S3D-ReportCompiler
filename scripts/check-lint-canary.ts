// Copyright (c) 2026 Jon Marcum
// SPDX-License-Identifier: MIT
/**
 * Proves `bun run lint` can fail: plants files inside the lint scope, each line built to break one
 * rule, and requires every rule to be reported on its own line.
 *
 *   - rules Bun has on by default, and rules only bunfig.toml turns on: the second kind goes silent
 *     if bunfig.toml is not read (a config that silently lints nothing once passed: `biome migrate`
 *     rewrote `"recommended": true` as `"preset": "none"`);
 *   - a file whose only finding is a WARNING: it must still fail the run (`--max-warnings 0`).
 *
 * The command is read from package.json's `lint` script, so the paths and flags live once.
 * `--no-script` is added because a `lint` script shadows `bun lint`, and would run this file again.
 * `bun lint` honours .gitignore, so the planted files must not be ignored.
 *
 * Run via:  bun run lint   (after the real lint)
 * Uses only node: builtins, so it also runs on Node.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const m = String(pkg.scripts?.lint ?? "").match(/^bun lint --max-warnings 0 (\S[^&]*?) &&/);
if (!m) fail(`package.json "lint" must start "bun lint --max-warnings 0 <paths> &&"`);
const paths = m[1].split(/\s+/);
if (!paths.includes("scripts")) fail(`the lint scope must hold scripts/; it is ${paths.join(" ")}`);
const missing = paths.filter((p) => !existsSync(join(root, p)));
if (missing.length) fail(`listed path(s) do not exist: ${missing.join(", ")}`);

/** Each rule and a line that breaks it. */
const errors: [rule: string, code: string][] = [
  // Bun's defaults
  ["no-debugger", "export function a(): void { debugger; }"],
  ["@typescript-eslint/no-explicit-any", "export const b = (x: any): number => x;"],
  ["no-var", "export function c(): number { var v = 1; return v; }"],
  // only bunfig.toml turns these on
  ["eqeqeq", "export const d = (x: number): boolean => x == 1;"],
  ["require-await", "export async function e(): Promise<number> { return 1; }"],
  [
    "no-cond-assign",
    "export function f(r: RegExp): void { let h; while ((h = r.exec('')) !== null) r.test(h[0]); }",
  ],
  [
    "@typescript-eslint/no-non-null-assertion",
    "export const g = (o: { p?: string }): string => o.p!;",
  ],
  ["no-restricted-globals", "export const h = (x: number): boolean => isNaN(x);"],
];
/** A rule Bun reports as a warning, alone in its file. */
const warnings: [rule: string, code: string][] = [
  ["no-useless-assignment", "export function i(x: number): number { let n = 0; n = x; return n; }"],
];

let problems = 0;
for (const [what, cases] of [
  ["errors", errors],
  ["a warning alone", warnings],
] as const) {
  const planted = join(root, "scripts", "__lint_canary.ts");
  let r: { status: number | null; stdout: string; stderr: string };
  try {
    writeFileSync(planted, `${cases.map(([, code]) => code).join("\n")}\n`);
    r = spawnSync(
      "bun",
      ["lint", "--no-script", "--format", "json", "--max-warnings", "0", ...paths],
      { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 },
    );
  } finally {
    rmSync(planted, { force: true });
  }
  if (r.status !== 1) {
    problems++;
    console.log(`❌ with ${what} planted, the lint exited ${r.status}, not 1\n${r.stderr}`);
  }
  let found: { rule: string | null; line: number; severity: number }[] = [];
  try {
    const files = JSON.parse(r.stdout) as {
      filePath: string;
      messages: { ruleId: string | null; line: number; severity: number }[];
    }[];
    found = files
      .filter((f) => basename(f.filePath) === basename(planted))
      .flatMap((f) => f.messages.map((x) => ({ ...x, rule: x.ruleId })));
  } catch {
    problems++;
    console.log(`❌ the lint's JSON report could not be read:\n${r.stdout.slice(0, 500)}`);
  }
  cases.forEach(([rule], i) => {
    const fired = found.some((x) => x.rule === rule && x.line === i + 1);
    if (!fired) problems++;
    console.log(`${fired ? "✅" : "❌"} ${rule}`);
  });
  if (what === "a warning alone" && found.some((x) => x.severity !== 1)) {
    problems++;
    console.log("❌ the warning case holds an error: it no longer proves --max-warnings 0");
  }
}

console.log(
  problems
    ? `❌ lint canary: ${problems} problem(s)`
    : `✅ lint canary: ${errors.length + warnings.length} rules fire`,
);
process.exit(problems ? 1 : 0);

function fail(msg: string): never {
  console.log(`❌ lint canary: ${msg}`);
  process.exit(1);
}
