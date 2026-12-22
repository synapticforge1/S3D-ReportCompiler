#!/usr/bin/env bun
// Copyright (c) 2026 Jon Marcum
// SPDX-License-Identifier: MIT
/**
 * @module
 *
 * CLI entry point for `@jrmarcum/s3d-reportcompiler`. Compiles every .html file
 * in a folder into a single combined PDF, then proves nothing was lost.
 *
 * The programmatic API is the pure core, which has no I/O and runs in a browser
 * too -- import `@jrmarcum/s3d-reportcompiler` for that. This file is the
 * orchestration around it.
 */
// main.ts
//
// Compiles every .html file in a folder into a single combined PDF.
//
//   bun         main.ts [htmlDir] [output.pdf] [options]
//   node        main.ts [htmlDir] [output.pdf] [options]
//   deno run -A main.ts [htmlDir] [output.pdf] [options]
//   bun         main.ts <reports.zip> [options]     (the PDF is added to the zip)
//
//     --no-keep-html  discard the baked HTML after rendering
//     --no-optimize   skip the recompression pass
//     --no-verify     skip the final conservation check (not advisable for a
//                     document that will be issued)
//
// Default layout, relative to the CURRENT WORKING DIRECTORY. Either standing
// place works, because that is how someone will actually reach for it:
//
//     in the project folder            in the reports folder
//       HTMLFilesToBeCompiled/*.html     *.html
//       CompiledPDF/                     CompiledPDF/
//
// CompiledPDF/ is created if missing and holds BOTH outputs --
// combined_report.html (what Chrome was given) and combined_report.pdf.
//
// Resolving from the working directory rather than from this file's location is
// what makes the tool relocatable: installed globally from JSR, the script lives
// in a cache directory that will never contain anyone's reports. Both paths are
// overridable positionally. Keeping input and output apart means the input scan
// can never see a build artifact of its own. From a clone, run `bun install`
// first: Bun, Node and Deno all read that node_modules (jsr.json sets Deno's
// "nodeModulesDir": "manual"). Installed from npm or JSR, the dependencies come
// with the package.
//
// ---------------------------------------------------------------------------
// Layout
//
//   src/report_core.ts     pure transforms, no I/O -- runs in a browser too
//   src/report_runtime.ts  filesystem and process access, one runtime adapter
//   main.ts                (this file) orchestration and reporting
//
// ---------------------------------------------------------------------------
// Why it works this way
//
// These SkyCiv reports cannot be rendered by a JavaScript-free engine: the CSS
// hides the report behind `visibility: hidden` until MathJax finishes
// typesetting and jQuery reveals it, and every equation is stored as LaTeX
// between delimiters. So the pipeline is:
//
//   1. BAKE   Pre-render the maths with MathJax's Node API, strip the scripts,
//             and inline the fonts. The result is static and makes no network
//             requests -- no CDN outage or slow fetch can produce a half
//             typeset page, which was the main fragility of rendering the
//             original files directly.
//
//             Which strings delimit an equation is read from each report's own
//             tex2jax configuration rather than hard-coded, so a template that
//             changes delimiters keeps working.
//
//   1b. GUARD Refuse to emit a PDF that still contains LaTeX. An unrecognised
//             delimiter raises no error on its own -- it simply never matches --
//             so the baked document is scanned for surviving delimiters and TeX
//             commands, and the build fails if any are found.
//
//   2. RENDER All reports concatenated into ONE document and rendered in a
//             single browser pass. This is what makes the output small: the
//             engine embeds the shared section image and each font subset once
//             instead of once per report.
//
//   3. OPTIMIZE Chrome writes its non-stream objects uncompressed. Repacking
//             them into compressed object streams roughly halves the file with
//             no loss.
//
//   4. VERIFY Re-read the sources and the finished PDF and prove that every
//             word and number survived, that no graphic was sliced by a page
//             break, and that no LaTeX went unrendered. The build exits
//             non-zero if anything is missing, so it can gate a release.
//
// Measured on a 48-report set: 3.35 MB / 380 pages, versus 9.46 MB
// from a render-then-merge approach.
//
// Maths is encoded as CHTML (real text in an embedded font) rather than SVG.
// SVG output turns every glyph into a vector outline and produces a 52 MB file;
// CHTML also leaves the equations selectable and searchable.
// ---------------------------------------------------------------------------

import { inflateSync } from "node:zlib";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObjectCopier,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from "pdf-lib";
import { optimizeJpeg } from "./src/report_jpeg.ts";

import {
  assembleDocument,
  assembleReports,
  audit,
  bakeBody,
  bakeStyle,
  buildMathRegex,
  compareAgainstPdf,
  compareEachReport,
  findReportStarts,
  decodeReport,
  delimSignatures,
  drawnImages,
  drawnSvgAncestors,
  drawnSvgs,
  extractSourceTokens,
  findBrokenReferences,
  findLeftoverMath,
  inlineLinkedImages,
  linkedImages,
  MATHJAX_FONTS,
  mathStats,
  mathStyleSheet,
  type PdfObservations,
  parseDelimiters,
  readerBody,
  skippedDelims,
  sniffImageType,
  sortReportNames,
  svgStyleWarnings,
  bakeContainment,
  bakeRemovals,
  bakeWarnings,
  cssWarnings,
  checkZipUpdate,
  readZipReports,
  VERSION,
  zipWithFile,
} from "./src/report_core.ts";
import { renderDocument } from "./src/report_render.ts";

import * as rt from "./src/report_runtime.ts";
import { compareStyles, printedWords, styledWords } from "./src/report_style.ts";
import { decodeWebp } from "./src/report_webp.ts";
import {
  compareSvg,
  filterShows,
  type PdfRun,
  type PdfRunStyle,
  type PdfShading,
  type PdfClip,
  type PdfMask,
  pdfMaskValue,
  type PdfVector,
  type Polyline,
  readSvg,
} from "./src/report_svg.ts";

// Generous ceiling, not a fixed wait -- the browser exits as soon as the page
// settles. The baked HTML fetches nothing, so this only has to cover layout.
const VIRTUAL_TIME_BUDGET_MS = 180_000;

// Split on a SINGLE leading dash, not a double one. Splitting on "--" would file
// `-v` under positionals, and the tool would go looking for a folder named "-v"
// instead of printing its version -- an unknown short option has to be rejected,
// not silently reinterpreted as a path.
const argv = rt.args();
const positional = argv.filter((a) => !a.startsWith("-"));
const flags = argv.filter((a) => a.startsWith("-"));

// The baked HTML is kept by default: it is the exact document Chrome was handed,
// so it is what makes a result inspectable afterwards. `--keep-html` is still
// accepted and means what it says -- it just asks for the default.
const keepHtml = !flags.includes("--no-keep-html");
const optimize = !flags.includes("--no-optimize");
const verify = !flags.includes("--no-verify");

// Reject unknown options rather than ignoring them: a mistyped --no-optimise
// would otherwise silently do the opposite of what was asked.
const KNOWN_FLAGS = [
  "--keep-html",
  "--no-keep-html",
  "--no-optimize",
  "--no-verify",
  "-v",
  "--version",
  "-h",
  "--help",
  "-?",
];
const unknownFlags = flags.filter((f) => !KNOWN_FLAGS.includes(f));
if (unknownFlags.length > 0) {
  console.error(`Unknown option(s): ${unknownFlags.join(", ")}\n`);
  console.error(`Supported: ${KNOWN_FLAGS.join(", ")}`);
  console.error(`Run with --help for what they do.`);
  rt.exit(1);
}
// Two that contradict each other are a mistake, not a choice: --no-keep-html used to win silently.
if (flags.includes("--keep-html") && flags.includes("--no-keep-html")) {
  console.error("--keep-html and --no-keep-html contradict each other: give one.");
  rt.exit(1);
}

if (flags.includes("-v") || flags.includes("--version")) {
  console.log(VERSION);
  rt.exit(0);
}

/** Usage text. Shared by --help and by the "nothing to do" paths below. */
function helpText(): string {
  return `s3d-reportcompiler ${VERSION}

Compiles a folder of SkyCiv design reports into ONE combined PDF, then checks
that every word, number and figure in the reports survived into it.

USAGE
  s3d-reportcompiler                        compile the reports here
  s3d-reportcompiler <reportsFolder>
  s3d-reportcompiler <reportsFolder> <output.pdf>
  s3d-reportcompiler <reports.zip>

THE SIMPLE WAY
  Open a terminal in the folder holding your member_*.html reports and run the
  command with no arguments. It finds them, and writes the result to a new
  CompiledPDF folder beside them:

      CompiledPDF/combined_report.pdf     <- the document
      CompiledPDF/combined_report.html    <- the baked reports the PDF was made from

  It also works one level up, from a folder containing HTMLFilesToBeCompiled/.

STRAIGHT FROM SKYCIV'S ZIP
  Give it the zip SkyCiv downloaded. Nothing is unpacked: its .html entries are
  the reports, and once the PDF has PASSED its check it is added INTO the zip,
  named after it (pack.zip gets pack.pdf). The reports in the zip are not
  touched, and a failed build leaves the zip exactly as it was.

      s3d-reportcompiler "C:\\Users\\me\\Downloads\\pack.zip"

  The intermediate HTML is kept beside the zip (pack.html). Run it again and
  the PDF in the zip is replaced. A zip holding anything but a flat set of
  .html reports is refused, naming what else is in it. If the PDF passes but
  cannot be added (the zip is open in another program), it is kept beside the
  zip as pack.verified.pdf, and the build ends with an error.

IF YOU WANT TO CHOOSE THE PATHS
  Quote anything containing spaces.

      s3d-reportcompiler "C:\\Jobs\\Gate Calcs\\Reports"
      s3d-reportcompiler "C:\\Jobs\\Gate Calcs\\Reports" "C:\\Jobs\\GateCalcs.pdf"

  The second argument names the PDF, and the folder above it is created if it
  does not exist. It must end in .pdf: a file already there is replaced.

OPTIONS
  --keep-html     keep the intermediate HTML beside the PDF (the default)
  --no-keep-html  delete the intermediate HTML after a good build, leaving only
                  the PDF (a failed build keeps it: it is the first thing to read)
  --no-optimize   skip the recompression pass (the PDF ends up ~2x larger)
  --no-verify     skip the check that nothing was lost. NOT ADVISABLE for a
                  document that will be issued or sealed -- the check is the
                  only thing proving a value was not silently dropped, and a
                  dropped value still looks right on the page.
  -v, --version   print the version and exit
  -h, -?, --help  print this and exit

REQUIREMENTS
  Google Chrome or Microsoft Edge must be installed -- it renders every report
  holding maths or a drawing (see the renderers below). If it is somewhere
  unusual, point at it:

      Windows   set CHROME_PATH=C:\\Path\\To\\chrome.exe
      macOS     export CHROME_PATH=/Applications/…/Google Chrome
      Linux     export CHROME_PATH=/usr/bin/chromium

  Chrome runs with its sandbox on (off only as root, where it cannot start
  with one). If the build reports that Chrome found no usable sandbox -- some
  Linux hosts give an ordinary user none -- turn it off for that build:

      Linux     S3D_CHROME_NO_SANDBOX=1 s3d-reportcompiler

  The build then prints "sandbox: OFF". The reports' own code stays blocked
  either way. S3D_CHROME_NO_SANDBOX takes 1, true or yes (or 0, false, no);
  anything else stops the build, as does a CHROME_PATH that names no file.

  Each Chrome run is stopped if it has not finished in 10 minutes (a set split
  around natively drawn reports runs Chrome once per part). For a very large
  set allow it longer, in milliseconds: S3D_CHROME_TIMEOUT_MS=1800000

  Two renderers draw the reports: Chrome, and this package's own (no browser;
  fonts embedded from the package), which draws a subset of HTML and CSS --
  SkyCiv's model reports, which Chrome cannot print when they are large. By
  default (S3D_RENDERER=auto) a report holding maths or a drawing goes to
  Chrome, any other is drawn natively, and one the native renderer cannot draw
  goes to Chrome; the build names the renderer of each report, and why. The
  parts are joined into one PDF and checked as one.

      S3D_RENDERER=chrome   every report through Chrome
      S3D_RENDERER=native   every report natively; stops, naming what it
                            cannot draw (no browser needed)

  Chrome is needed only when a report goes to it. S3D_RENDERER takes auto,
  chrome or native; anything else stops the build.

  The first run in a folder downloads maths fonts once and caches them in
  .mathjax-fonts in the folder you run it FROM, so later runs from there work
  offline. Run from another folder, it downloads them again.

  Until a build passes its check, its PDF is named <name>.unverified.pdf; only
  a pass (or --no-verify) gives it the name you asked for.

WHAT "PASS" AT THE END MEANS
  Every distinct word and number in your reports was found in the PDF, no
  figure was cut across a page break, no equation was left unrendered, and
  every report contributed a page. If anything is missing the command says so
  and exits with an error rather than handing you a plausible-looking file.

  Read the "diagram(s) checked" count: it reports how many diagrams the split
  check actually recognised. A low number means it did not run on the rest,
  not that they are fine.`;
}

if (flags.includes("-h") || flags.includes("--help") || flags.includes("-?")) {
  console.log(helpText());
  rt.exit(0);
}

// Two positionals at most, and a third is an error, not ignored: an unquoted path
// with a space arrives as two arguments, so `reports C:\My Docs\out.pdf` would
// write a PDF named "C:\My" and drop the rest without a word.
// An EMPTY argument is refused too: `s3d-reportcompiler "$DIR" out.pdf` with DIR unset passes "",
// which resolved to the working directory -- compiling whatever is here, silently.
if (positional.some((p) => p.trim() === "")) {
  console.error(
    `An empty path argument was given (position ${positional.findIndex((p) => p.trim() === "") + 1}).`,
  );
  console.error(`If it came from a variable, the variable is probably unset. Name the folder,`);
  console.error(`or leave the argument out to use the default layout.`);
  rt.exit(1);
}
if (positional.length > 2) {
  console.error(`Too many arguments (${positional.length}); expected a reports folder and an`);
  console.error(`output PDF at most. Received:`);
  for (const p of positional) console.error(`  ${p}`);
  console.error(`\nA path containing spaces must be quoted as ONE argument:`);
  console.error(`  s3d-reportcompiler "C:\\Jobs\\Gate Calcs\\Reports" "C:\\Jobs\\Gate Calcs.pdf"`);
  rt.exit(1);
}

// Settings that are SET but cannot be honoured stop the build, named -- never a silent fallback.
// A mistyped CHROME_PATH used to render with whatever other browser was found; any value of
// S3D_CHROME_NO_SANDBOX but "1" was silently ignored (2026-11-06).
const settingError = (msg: string): never => {
  console.error(`${msg}\n`);
  console.error("Run with --help for what each setting accepts.");
  return rt.exit(1);
};
const sandboxSetting = (rt.env("S3D_CHROME_NO_SANDBOX") ?? "").trim().toLowerCase();
if (!["", "0", "1", "false", "true", "no", "yes"].includes(sandboxSetting)) {
  settingError(
    `S3D_CHROME_NO_SANDBOX=${JSON.stringify(sandboxSetting)} is not 1/true/yes or 0/false/no.`,
  );
}
const sandboxOptOut = ["1", "true", "yes"].includes(sandboxSetting);
// Roadmap task 19, target 1 (owner, 2026-11-12): which renderer draws each report. `auto` (the
// default) sends a report holding maths or a drawing to Chrome, draws any other with this
// package's own renderer, and sends one it refuses to Chrome, named; `chrome` is the behaviour
// before it, every report through Chrome; `native` draws every report natively or stops. Everything
// after the render -- packing, the whole verification -- is the same for both.
const rendererSetting = (rt.env("S3D_RENDERER") ?? "").trim().toLowerCase();
if (!["", "auto", "chrome", "native"].includes(rendererSetting)) {
  settingError(
    `S3D_RENDERER=${JSON.stringify(rendererSetting)} is not "auto", "chrome" or "native".`,
  );
}
const rendererMode = (rendererSetting || "auto") as "auto" | "chrome" | "native";
const timeoutSetting = rt.env("S3D_CHROME_TIMEOUT_MS");
const chromeTimeoutMs =
  timeoutSetting === undefined || timeoutSetting.trim() === ""
    ? 10 * 60_000
    : Number(timeoutSetting);
// At most what a timer can hold: past 2^31 - 1 ms a timer fires after 1 ms, so "a very long
// time" killed Chrome at once (2026-11-06 review).
if (
  !Number.isFinite(chromeTimeoutMs) ||
  chromeTimeoutMs < 1 ||
  chromeTimeoutMs > rt.MAX_TIMEOUT_MS
) {
  settingError(
    `S3D_CHROME_TIMEOUT_MS=${JSON.stringify(timeoutSetting)} is not a number of milliseconds from 1 ` +
      `to ${rt.MAX_TIMEOUT_MS} (about 24 days).`,
  );
}
const chromeSetting = rt.env("CHROME_PATH");
if (chromeSetting && !(await rt.fileExists(chromeSetting))) {
  settingError(
    `CHROME_PATH names no file:\n  ${chromeSetting}\n\nFix it, or unset it to use an installed Chrome or Edge.`,
  );
}

// Default layout: reports in one folder, output in another, so the input scan
// can never see a build artifact and the two concerns stay separate on disk.
const INPUT_DIR = "HTMLFilesToBeCompiled";
const OUTPUT_DIR = "CompiledPDF";

// Resolved from where the tool was INVOKED, not from where it is installed.
// A globally installed copy lives in a registry cache; defaulting to that
// directory would be defaulting to a folder that can never hold reports.
const workingDir = rt.cwd();
if (!workingDir && !positional[0]) {
  console.error(
    "Could not determine the working directory; pass the HTML folder as the first argument.",
  );
  rt.exit(1);
}

// Two ways of standing in the right place, both of which should just work:
//
//   in the project folder   ./HTMLFilesToBeCompiled/*.html  ->  ./CompiledPDF/
//   in the reports folder   ./*.html                        ->  ./CompiledPDF/
//
// So the input folder is the nested one if it exists, and the working directory
// itself otherwise. The output always lands under the working directory, which
// is what puts CompiledPDF/ inside the reports folder in the second case.
const nestedInput = rt.joinPath(workingDir, INPUT_DIR);

// Both are resolved to absolute paths, because a relative one supplied on the
// command line reaches Chrome as-is and Chrome will not resolve it -- it fails
// with "cannot find the path specified" on stderr and still exits 0. The
// defaults were never exposed to this (they are built from an absolute cwd),
// which is exactly why it would have gone unnoticed.
// A SkyCiv zip (roadmap task 16): the reports are its .html entries, read in memory, and after a
// PASS the verified PDF is added back into the zip, under the zip's own name. The working files --
// the baked HTML, the PDF until it is in the zip -- sit beside the zip. Resolved to the REAL path,
// so a link to a zip updates the zip, not the link.
let zipPath: string | null = null;
if (positional[0] !== undefined && /\.zip$/i.test(positional[0].trim())) {
  const given = await rt.resolvePath(positional[0]);
  if (!(await rt.fileExists(given))) {
    console.error(`No such zip file:\n  ${given}\n`);
    console.error("Check the path; if it contains spaces, wrap the whole path in quotes.");
    rt.exit(1);
  }
  if (positional[1] !== undefined) {
    console.error("A zip takes no output argument: the verified PDF is added to the zip itself.");
    console.error(`Run:  s3d-reportcompiler "${given}"`);
    rt.exit(1);
  }
  // The PDF goes into a package that will be issued; an unchecked one must not.
  if (!verify) {
    console.error("--no-verify cannot be used with a zip: only a verified PDF is added to it.");
    rt.exit(1);
  }
  zipPath = await rt.realPath(given);
}
const zipDir = zipPath === null ? "" : zipPath.replace(/[\\/][^\\/]*$/, "");
const zipStem = zipPath === null ? "" : rt.baseName(zipPath).replace(/\.zip$/i, "");
/** The PDF's name inside the zip. */
const zipPdfName = `${zipStem}.pdf`;

const htmlDir =
  zipPath !== null
    ? zipDir
    : await rt.resolvePath(
        positional[0] ?? ((await rt.dirExists(nestedInput)) ? nestedInput : workingDir),
      );

const outputPdf =
  zipPath !== null
    ? rt.joinPath(zipDir, zipPdfName)
    : await rt.resolvePath(
        positional[1] ?? rt.joinPath(workingDir, OUTPUT_DIR, "combined_report.pdf"),
      );

/**
 * Where a zip build keeps its PDF when it PASSED but could not be added to the zip -- one fixed
 * name, replaced by the next such run and removed by the next successful one, so a stale verified
 * PDF never sits beside the zip under the zip's own name (2026-11-06 review).
 */
const zipKeptPdf = zipPath === null ? "" : rt.joinPath(zipDir, `${zipStem}.verified.pdf`);

// The second argument names the PDF FILE, and only a .pdf: the file at that path is replaced, so
// `reports pack.zip` ("compile into the zip") deleted the zip, and `reports notes.docx` the
// document, before the build ran (2026-11-06 review).
if (zipPath === null && !/\.pdf$/i.test(outputPdf)) {
  console.error(`The output must be a .pdf file:\n  ${outputPdf}\n`);
  console.error("The second argument names the PDF to write, and a file of that name is replaced.");
  if (/\.zip$/i.test(outputPdf)) {
    console.error(`To add the PDF to a SkyCiv zip, give the zip as the ONLY argument:`);
    console.error(`  s3d-reportcompiler "${outputPdf}"`);
  }
  rt.exit(1);
}

// A folder where the build must write a file could not be replaced: Chrome's write failed
// ("Access is denied"), the run ended in a stack trace blaming Chrome, and a stray "<folder>.html"
// was left beside it.
// The unverified name in a folder build too (review 5): a folder there was blamed on Chrome, with
// the CHROME_PATH launcher hint.
const unverifiedPath = `${outputPdf.replace(/\.pdf$/i, "")}.unverified.pdf`;
for (const path of zipPath === null ? [outputPdf, unverifiedPath] : [unverifiedPath, zipKeptPdf]) {
  if (await rt.dirExists(path)) {
    console.error(`A folder is where the build must write a file:\n  ${path}\n`);
    console.error(
      zipPath === null && path === outputPdf
        ? `The second argument names the PDF itself, e.g. "${rt.joinPath(path, "combined_report.pdf")}".`
        : "Move or rename that folder, then re-run.",
    );
    rt.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Font inlining
//
// Cached in the working directory (not beside the reports) so repeat builds from there work
// offline; the first build is
// the only one that needs the network.
// ---------------------------------------------------------------------------

/**
 * A complete WOFF or WOFF2 file: its signature, and the total length its header records (bytes
 * 8–11, big-endian) equal to its size -- what a font download must be before it is kept. The
 * signature alone passed a file cut off mid-download (it still starts `wOFF`); all 22 MathJax
 * fonts record their exact size (measured 2026-11-06).
 */
const isFont = (b: Uint8Array) =>
  b.length >= 12 &&
  ["wOFF", "wOF2"].includes(String.fromCharCode(b[0], b[1], b[2], b[3])) &&
  ((b[8] << 24) | (b[9] << 16) | (b[10] << 8) | b[11]) >>> 0 === b.length;

/**
 * Where a font is fetched from: its URL, or -- under the TEST hook `S3D_FONT_ORIGIN`, honoured
 * for a loopback address only -- the same path on that origin. The cache key is always the real
 * URL, so the hook changes where bytes come from, never where they are kept.
 */
function fontSource(url: string): string {
  const hook = rt.env("S3D_FONT_ORIGIN");
  if (!hook) return url;
  const host = new URL(hook).hostname;
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
    throw new Error(
      `S3D_FONT_ORIGIN=${hook} is not a loopback address. It is a TEST hook; unset it.`,
    );
  }
  return url.replace(/^https?:\/\/[^/]+/, hook.replace(/\/+$/, ""));
}

/** How long one font may take to download (each is under 100 kB). */
const FONT_FETCH_TIMEOUT_MS = 60_000;

/** How long one linked image may take to download. */
const LINK_FETCH_TIMEOUT_MS = 60_000;

/** The font cache's write failure is said once a build, not once a font. */
let fontCacheWarned = false;

/**
 * One font file, from the on-disk cache or downloaded once and cached.
 *
 * Cached under a folder named for the URL's directory -- which carries the MathJax version
 * (`…mathjax@3.2.2…`) -- so a MathJax update starts a fresh cache. Keyed by the file name alone,
 * as it was until 2026-11-06, an update would have embedded the old version's fonts beside the new
 * stylesheet, silently. The flat cache of earlier releases is adopted once: every release before
 * this used MathJax 3.2.2, so a flat file is that version's.
 *
 * Only a real font is kept: a 200 that is not one (a captive portal's login page, a proxy's error
 * page) is refused with nothing cached, and a cached file that is not one is fetched again.
 *
 * Writes to a scratch name and renames into place, so a build interrupted mid-write cannot leave a
 * truncated font that every later build silently reuses.
 *
 * @param cacheRoot `.mathjax-fonts` in the working directory
 */
async function fontBytes(url: string, cacheRoot: string): Promise<Uint8Array> {
  const name = rt.baseName(url).replace(/[^\w.-]/g, "_");
  // Bytes from the test hook are kept apart from the real cache: stored under the real key, a
  // test run in a working folder left the fake server's fonts for every later real build there.
  const dirKey =
    (rt.env("S3D_FONT_ORIGIN") ? "test-hook_" : "") +
    url
      .slice(0, url.length - rt.baseName(url).length)
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "")
      .replace(/[^\w.@-]/g, "_");
  const cacheDir = rt.joinPath(cacheRoot, dirKey);
  const cached = rt.joinPath(cacheDir, name);

  // A cache that cannot be written is said as such (it used to surface as "check the network") --
  // and costs only the cache: the font was downloaded and checked, so the build uses it. It used to
  // fail the build whose fonts had all arrived (review 4). True once the font is in the cache.
  const keep = async (bytes: Uint8Array, from: "downloaded" | "old cache"): Promise<boolean> => {
    const partial = `${cached}.partial`;
    try {
      await rt.mkdirp(cacheDir);
      await rt.writeFile(partial, bytes);
      await rt.rename(partial, cached);
      return true;
    } catch (e) {
      await rt.removeQuietly(partial);
      if (!fontCacheWarned) {
        fontCacheWarned = true;
        console.warn(
          `  warning: the font cache could not be written (${cacheDir}: ${(e as Error).message}); ` +
            (from === "downloaded"
              ? "the fonts were downloaded and are used, and the next build downloads them again"
              : "the fonts are used from the earlier release's cache, which is kept"),
        );
      }
      return false;
    }
  };

  try {
    const bytes = await rt.readFile(cached);
    if (isFont(bytes)) return bytes;
    await rt.removeQuietly(cached); // not a font: fetched again below
  } catch {
    // not cached yet
  }

  if (url.startsWith(`${MATHJAX_FONTS}/`)) {
    const legacy = rt.joinPath(cacheRoot, name);
    try {
      const bytes = await rt.readFile(legacy);
      if (isFont(bytes)) {
        // Removed only once it is in the new cache: removed regardless, a cache that could not be
        // written lost the earlier release's fonts, and the next offline build failed (review 5).
        if (await keep(bytes, "old cache")) await rt.removeQuietly(legacy);
        return bytes;
      }
    } catch {
      // no flat cache from an earlier release
    }
  }

  // Bounded, like the render: a stalled download held the build forever, before Chrome's own
  // timeout could apply (2026-11-07 review).
  let res: Response;
  let bytes: Uint8Array;
  try {
    res = await fetch(fontSource(url), { signal: AbortSignal.timeout(FONT_FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    if ((e as Error).name === "TimeoutError") {
      throw new Error(`${url} did not download within ${FONT_FETCH_TIMEOUT_MS / 1000} s`, {
        cause: e,
      });
    }
    throw e;
  }
  if (!isFont(bytes)) {
    throw new Error(
      `${url} did not return a font (${res.headers.get("content-type") ?? "no content type"}, ` +
        `${bytes.length} bytes) -- a captive portal or a proxy page, or a download cut short? ` +
        `Nothing was cached.`,
    );
  }
  await keep(bytes, "downloaded");
  return bytes;
}

/**
 * Replace every `url(...)` in a stylesheet with a base64 data URI, making the
 * document hermetic — no CDN can be slow, blocked or down at render time.
 *
 * ⚠️ Every reference is resolved first, then rewritten in a single pass.
 * Substituting one at a time by substring is unsafe: a font name that is a
 * suffix of another would be rewritten inside its neighbour's URL too.
 */
async function inlineFonts(css: string, cacheDir: string): Promise<string> {
  const refs = [...new Set([...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1]))];

  // Resolve every reference first, then rewrite in a single pass. Substituting
  // one reference at a time by substring is unsafe: any font name that is a
  // suffix of another would be rewritten inside its neighbour's URL too.
  const inlined = new Map<string, string>();
  let total = 0;

  for (const ref of refs) {
    const url = ref.startsWith("http") ? ref : `${MATHJAX_FONTS}/${rt.baseName(ref)}`;

    const bytes = await fontBytes(url, cacheDir);
    total += bytes.length;

    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    inlined.set(ref, `data:font/woff;base64,${btoa(binary)}`);
  }

  const out = css.replace(/url\(["']?([^"')]+)["']?\)/g, (whole, ref) => {
    const data = inlined.get(ref);
    return data ? `url("${data}")` : whole;
  });

  console.log(`  fonts:    ${refs.length} inlined (${(total / 1e3).toFixed(0)} kB)`);
  return out;
}

// ---------------------------------------------------------------------------
// Verification: the PDF half
// ---------------------------------------------------------------------------

/**
 * Read the finished PDF back **from disk** and record what is actually in it.
 *
 * Deliberately re-reads the artifact rather than trusting anything held in
 * memory: the file that ships is the file that gets checked.
 *
 * Counts image *paints*, not images — a figure straddling a page break is
 * painted on both pages, so a count above the expected number means a split.
 * Tracks drawing as well as text, because a page holding only a diagram has no
 * extractable text and calling it blank would fail a correct build.
 */
/**
 * A page's text as a reader sees it: items that touch on one line are joined (a word or number
 * cut into kerned pieces, a maths expression drawn glyph by glyph), and items that stand APART --
 * a gap of more than 0.15 of the text's height, or a raise or drop of more than 0.3 of it (a
 * superscript, a subscript) -- are separated by a space; a new line by a line break. Joined with
 * nothing at all, two table cells "12" and "5", or the axis ticks "0 2 4 6", read as "125" and
 * "0246", and a value check could not tell them from the numbers they are not (2026-11-08, class
 * B). Measured on the samples: kerned pieces touch (gap 0), word gaps and cells are 0.2–5 heights.
 */
// ---------------------------------------------------------------------------
// Image pixels (roadmap task 18 item 5). Each drawn source image is decoded by the verification's
// OWN decoders and compared, pixel for pixel, with the image the PDF draws: a count of images
// said nothing of what they showed. Measured on Chrome's PDFs: a PNG or GIF is written as its
// decoded pixels at full resolution (a GIF's first frame), a JPEG as its own bytes.
// ---------------------------------------------------------------------------

/** An image's pixels, 8-bit RGBA, row by row from the top. */
type Pixels = { width: number; height: number; data: Uint8Array<ArrayBufferLike> };

/** A PNG, every colour type and bit depth, with its palette, transparency and Adam7 interlace. */
function decodePng(png: Uint8Array): Pixels {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => png[i] === b)) throw new Error("not a PNG");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  let palette: Uint8Array<ArrayBufferLike> = new Uint8Array();
  let trns: Uint8Array<ArrayBufferLike> | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= png.length;) {
    const len = view.getUint32(at);
    const name = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + len);
    if (name === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      [depth, type] = [body[8], body[9]];
      interlace = body[12];
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") trns = body;
    else if (name === "IDAT") idat.push(body);
    else if (name === "IEND") break;
    at += 12 + len;
  }
  const joined = new Uint8Array(idat.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of idat) {
    joined.set(c, offset);
    offset += c.length;
  }
  const raw = inflateSync(joined);
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (channels === undefined || ![1, 2, 4, 8, 16].includes(depth)) {
    throw new Error(`PNG colour type ${type}, depth ${depth}`);
  }
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const max = (1 << depth) - 1;
  const out = new Uint8Array(width * height * 4);
  const sample = (row: Uint8Array, i: number) => {
    if (depth === 8) return row[i];
    if (depth === 16) return (row[2 * i] << 8) | row[2 * i + 1];
    const bit = i * depth;
    return (row[bit >> 3] >> (8 - depth - (bit & 7))) & max;
  };
  const to8 = (v: number) =>
    depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / max);
  const key = (k: number) => (trns === null ? -1 : (trns[2 * k] << 8) | trns[2 * k + 1]);
  const passes = interlace
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  let pos = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((width - x0) / dx);
    const ph = Math.ceil((height - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * bitsPerPixel) / 8);
    let prev = new Uint8Array(stride);
    for (let r = 0; r < ph; r++) {
      const filter = raw[pos++];
      const line = Uint8Array.from(raw.subarray(pos, pos + stride));
      pos += stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        if (filter === 1) line[i] = (line[i] + a) & 255;
        else if (filter === 2) line[i] = (line[i] + b) & 255;
        else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 255;
        else if (filter === 4) {
          const p = a + b - c;
          const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
          line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
        } else if (filter !== 0) throw new Error(`PNG filter ${filter}`);
      }
      prev = line;
      for (let x = 0; x < pw; x++) {
        const s = (k: number) => sample(line, x * channels + k);
        let px: number[];
        if (type === 0) px = [to8(s(0)), to8(s(0)), to8(s(0)), s(0) === key(0) ? 0 : 255];
        else if (type === 2) {
          const clear = s(0) === key(0) && s(1) === key(1) && s(2) === key(2);
          px = [to8(s(0)), to8(s(1)), to8(s(2)), clear ? 0 : 255];
        } else if (type === 3) {
          const k = s(0);
          px = [
            palette[3 * k] ?? 0,
            palette[3 * k + 1] ?? 0,
            palette[3 * k + 2] ?? 0,
            trns && k < trns.length ? trns[k] : 255,
          ];
        } else if (type === 4) px = [to8(s(0)), to8(s(0)), to8(s(0)), to8(s(1))];
        else px = [to8(s(0)), to8(s(1)), to8(s(2)), to8(s(3))];
        out.set(px, ((y0 + r * dy) * width + (x0 + x * dx)) * 4);
      }
    }
  }
  return { width, height, data: out };
}

/** A GIF's FIRST frame on its logical screen (what Chrome prints, measured), transparency kept. */
function decodeGif(gif: Uint8Array): Pixels {
  const head = String.fromCharCode(...gif.subarray(0, 6));
  if (head !== "GIF87a" && head !== "GIF89a") throw new Error("not a GIF");
  const u16 = (at: number) => gif[at] | (gif[at + 1] << 8);
  const width = u16(6);
  const height = u16(8);
  let at = 13;
  let global: Uint8Array<ArrayBufferLike> = new Uint8Array();
  if (gif[10] & 0x80) {
    const size = 3 * (2 << (gif[10] & 7));
    global = gif.subarray(at, at + size);
    at += size;
  }
  const out = new Uint8Array(width * height * 4); // a transparent screen
  let transparent = -1;
  const blocks = () => {
    const parts: number[] = [];
    while (gif[at] !== 0 && at < gif.length) {
      for (let k = 1; k <= gif[at]; k++) parts.push(gif[at + k]);
      at += gif[at] + 1;
    }
    at++;
    return parts;
  };
  while (at < gif.length) {
    const kind = gif[at++];
    if (kind === 0x21) {
      const label = gif[at++];
      const body = blocks();
      if (label === 0xf9 && body.length >= 4) transparent = body[0] & 1 ? body[3] : -1;
    } else if (kind === 0x2c) {
      const [left, top, w, h, flags] = [
        u16(at),
        u16(at + 2),
        u16(at + 4),
        u16(at + 6),
        gif[at + 8],
      ];
      at += 9;
      let table = global;
      if (flags & 0x80) {
        const size = 3 * (2 << (flags & 7));
        table = gif.subarray(at, at + size);
        at += size;
      }
      const minCode = gif[at++];
      const data = blocks();
      // LZW, least significant bit first, codes widening from minCode + 1 bits to 12.
      const clear = 1 << minCode;
      const indices: number[] = [];
      let size = minCode + 1;
      let dict: number[][] = [];
      const reset = () => {
        dict = Array.from({ length: clear + 2 }, (_, k) => (k < clear ? [k] : []));
        size = minCode + 1;
      };
      reset();
      let prev: number[] | null = null;
      for (let bit = 0; bit + size <= data.length * 8;) {
        let code = 0;
        for (let k = 0; k < size; k++, bit++) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << k;
        if (code === clear) {
          reset();
          prev = null;
          continue;
        }
        if (code === clear + 1) break;
        let entry: number[];
        if (code < dict.length) entry = dict[code];
        else if (prev !== null) entry = [...prev, prev[0]];
        else throw new Error("GIF data does not decode");
        indices.push(...entry);
        if (prev !== null && dict.length < 4096) dict.push([...prev, entry[0]]);
        if (dict.length === 1 << size && size < 12) size++;
        prev = entry;
      }
      const rows: number[] = [];
      if (flags & 0x40)
        for (const [s, d] of [
          [0, 8],
          [4, 8],
          [2, 4],
          [1, 2],
        ])
          for (let y = s; y < h; y += d) rows.push(y);
      else for (let y = 0; y < h; y++) rows.push(y);
      rows.forEach((y, r) => {
        for (let x = 0; x < w; x++) {
          const k = indices[r * w + x];
          if (k === undefined || k === transparent) continue;
          const o = ((top + y) * width + left + x) * 4;
          if (top + y >= height || left + x >= width) continue;
          out.set([table[3 * k] ?? 0, table[3 * k + 1] ?? 0, table[3 * k + 2] ?? 0, 255], o);
        }
      });
      return { width, height, data: out }; // the first frame only
    } else break;
  }
  throw new Error("GIF has no frame");
}

/** A JPEG's pixels as pdf.js decodes it: the same decoder that reads the PDF, its bytes unchanged. */
async function decodeJpeg(jpeg: Uint8Array): Promise<Pixels> {
  const doc = await PDFDocument.create();
  const image = await doc.embedJpg(jpeg);
  doc
    .addPage([image.width, image.height])
    .drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const read = await pdfjs.getDocument({ data: await doc.save() }).promise;
  const page = await read.getPage(1);
  const ops = await page.getOperatorList();
  const name = ops.argsArray[ops.fnArray.indexOf(pdfjs.OPS.paintImageXObject)]?.[0] as string;
  const img = await pdfImage(page, name);
  if (img === null) throw new Error("JPEG does not decode");
  return img;
}

/** A painted image's pixels from pdf.js, as RGBA. */
async function pdfImage(
  page: {
    objs: { get: (n: string, cb: (v: unknown) => void) => void };
    commonObjs: { get: (n: string, cb: (v: unknown) => void) => void };
  },
  name: string,
): Promise<Pixels | null> {
  const store = name.startsWith("g_") ? page.commonObjs : page.objs;
  const i = (await new Promise<unknown>((resolve) => store.get(name, resolve))) as {
    width?: number;
    height?: number;
    kind?: number;
    data?: Uint8ClampedArray;
  } | null;
  if (!i?.data || !i.width || !i.height) return null;
  const n = i.width * i.height;
  const data = new Uint8Array(n * 4);
  for (let k = 0; k < n; k++) {
    if (i.kind === 3) data.set(i.data.subarray(4 * k, 4 * k + 4), 4 * k);
    else if (i.kind === 2)
      data.set([i.data[3 * k], i.data[3 * k + 1], i.data[3 * k + 2], 255], 4 * k);
    else {
      const on = (i.data[k >> 3] >> (7 - (k & 7))) & 1;
      data.set(on ? [255, 255, 255, 255] : [0, 0, 0, 255], 4 * k);
    }
  }
  return { width: i.width, height: i.height, data };
}

/**
 * How two images differ, as a reader sees them -- each composited over the white page: null when
 * they match (within 2 levels of 255 a channel: Chrome's alpha rounding measured under 1).
 */
function imageDifference(a: Pixels, b: Pixels): string | null {
  if (a.width !== b.width || a.height !== b.height) {
    return `${b.width}x${b.height} drawn, ${a.width}x${a.height} in the source`;
  }
  let differ = 0;
  for (let k = 0; k < a.width * a.height; k++) {
    const [p, q] = [a.data[4 * k + 3] / 255, b.data[4 * k + 3] / 255];
    for (let c = 0; c < 3; c++) {
      const over = (img: Pixels, alpha: number) => alpha * img.data[4 * k + c] + (1 - alpha) * 255;
      if (Math.abs(over(a, p) - over(b, q)) > 2) {
        differ++;
        break;
      }
    }
  }
  return differ === 0 ? null : `${differ} of ${a.width * a.height} pixels differ`;
}

/** A tiling pattern's raster as the walk finds it: image id, unit square to page, its repeat. */
type RasterRef = { id: string; m: number[]; tile?: { pm: number[]; step: number[] } };

/** Every stylesheet of a report, in document order: a browser styles an inline SVG with all. */
function reportCss(source: string): string {
  return [
    ...source.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi),
  ]
    .map((m) => m[1])
    .join("\n");
}

/** The text of an `image/svg+xml` data URI, or null when it does not decode. */
function svgImageText(uri: string): string | null {
  const m = /^data:[^,]*?(;base64)?,(.*)$/is.exec(uri);
  try {
    return m?.[1]
      ? new TextDecoder().decode(
          Uint8Array.from(atob(m[2].replace(/\s+/g, "")), (c) => c.charCodeAt(0)),
        )
      : decodeURIComponent(m?.[2] ?? "");
  } catch {
    return null;
  }
}

/**
 * How many filtered elements a report's drawings hold, inline and SVG images (task 18 8i) -- those
 * that can show: one its viewport cuts away is painted as nothing (8k).
 */
function filteredElements(source: string): number {
  const css = reportCss(source);
  // one holding an feTile is written as a tiling-pattern FILL, not an image paint (measured, task
  // 18 8k): not counted here, matched as a fill by the drawing check
  const shown = (read: ReturnType<typeof readSvg>) =>
    read.filters.filter((f) => filterShows(f) && !f.primitives.some((p) => p.tag === "fetile"))
      .length;
  const around = drawnSvgAncestors(source);
  const inline = drawnSvgs(source).reduce(
    (n, svg, k) => n + shown(readSvg(svg, css, around[k] ?? [])),
    0,
  );
  const asImages = drawnImages(source)
    .filter((uri) => /^data:image\/svg\+xml/i.test(uri))
    .reduce((n, uri) => {
      const text = svgImageText(uri);
      return n + (text === null ? 0 : shown(readSvg(text)));
    }, 0);
  return inline + asImages;
}

/** A rectangle of an image's pixels, [x, y, width, height] (group 8f: Chrome writes a slice so). */
function cropPixels(p: Pixels, [x, y, w, h]: number[]): Pixels {
  if (x === 0 && y === 0 && w === p.width && h === p.height) return p;
  const data = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const at = ((y + row) * p.width + x) * 4;
    data.set(p.data.subarray(at, at + w * 4), row * w * 4);
  }
  return { width: w, height: h, data };
}

/** A drawn source image decoded, or why it cannot be. */
async function decodeSource(uri: string): Promise<Pixels | string> {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(uri);
  if (!m) return "not a data: URI";
  const mime = m[1].toLowerCase();
  const bytes = /;base64/i.test(m[2])
    ? Uint8Array.from(atob(m[3].replace(/\s+/g, "")), (c) => c.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(m[3]));
  try {
    if (mime === "image/png") return decodePng(bytes);
    if (mime === "image/gif") return decodeGif(bytes);
    if (mime === "image/jpeg" || mime === "image/jpg") return await decodeJpeg(bytes);
    // WebP by the check's own decoder (task 18 group 7b): libwebp's pixels, bit for bit (all 96
    // of libwebp's conformance vectors identical to dwebp's output)
    if (mime === "image/webp") return decodeWebp(bytes);
  } catch (e) {
    return `${mime} does not decode: ${(e as Error).message}`;
  }
  // SVG is drawn as paths, not pixels (roadmap task 18 group 8).
  return `${mime || "an unnamed type"} is not verified`;
}

/**
 * A line break that may fall INSIDE a token (U+2028): written at a wrap within one structure
 * element between two letters or digits. The core joins it where a source token stands whole
 * across it, and reads a line break everywhere else (task 18 item 3).
 */
const SOFT_BREAK = String.fromCharCode(0x2028);

/**
 * Between a page's text in content order and the same text in VISUAL lines (U+2029), in the page
 * texts given to the core: a row's cells pair on one visual line (`compareEachReport`), and a
 * positioned cell may be painted after the next row (measured).
 */
const VISUAL_LINES = String.fromCharCode(0x2029);

/**
 * A page's text in visual lines: items on one baseline (within 0.3 of their height), top to
 * bottom, each line left to right. Only to say what stands on one line -- reading order is
 * {@link pageText}'s.
 */
function visualLines(items: unknown[]): string {
  const lines: { y: number; h: number; parts: { x: number; s: string }[] }[] = [];
  for (const raw of items) {
    const it = raw as { str?: string; transform?: number[]; height?: number };
    if (typeof it.str !== "string" || !/\S/.test(it.str) || !Array.isArray(it.transform)) continue;
    const y = it.transform[5];
    const h = Math.abs(it.transform[3]) || it.height || 1;
    const line = lines.find((l) => Math.abs(l.y - y) < 0.3 * Math.max(h, l.h));
    if (line) line.parts.push({ x: it.transform[4], s: it.str });
    else lines.push({ y, h, parts: [{ x: it.transform[4], s: it.str }] });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((l) =>
      l.parts
        .sort((a, b) => a.x - b.x)
        .map((p) => p.s)
        .join(" "),
    )
    .join("\n");
}

function pageText(items: unknown[]): string {
  type Item = {
    str: string;
    transform: number[];
    width: number;
    height: number;
    hasEOL?: boolean;
    type?: string;
    id?: string;
  };
  let out = "";
  let prev: { x: number; y: number; w: number; h: number; mc: string } | null = null;
  // The marked content each item is drawn in: Chrome gives every block element its own, so two
  // pieces in one are one element's text, wrapped (measured: a `break-all` cell's "77.5", "312",
  // "34" share one; separate cells and paragraphs do not).
  const marks: string[] = [];
  // A line ended (an end-of-line item): what follows decides whether it is a break or a wrap.
  let ended: { mc: string } | null = null;
  let lastMc = "";
  // The last item that drew text, kept across an end of line.
  let last: { y: number; h: number } | null = null;
  const breakBefore = (str: string, mc: string, y: number, h: number) => {
    if (ended === null) return;
    // pdf.js ends a line wherever the next text jumps back left, even on the same baseline: a
    // positioned cell paints after the rest of its row and comes back to its own place. Still
    // one line, as a reader sees it (task 18 group 6).
    if (last !== null && Math.abs(y - last.y) < 0.3 * Math.max(h, last.h)) {
      out += " ";
      ended = null;
      return;
    }
    // Within one element, between two letters or digits: the wrap may split a token (`word-break:
    // break-all` printed 77.531234 as "77.5" / "312" / "34", and the build failed a correct PDF).
    // Chrome writes no space at a line's end even at a word wrap, so which it was is the source's
    // to say: the core joins it only where a source token stands whole across it.
    const inToken =
      ended.mc !== "" &&
      ended.mc === mc &&
      /[\p{L}\p{N}.,]$/u.test(out) &&
      /^[\p{L}\p{N}.,]/u.test(str);
    out += inToken ? SOFT_BREAK : "\n";
    ended = null;
  };
  for (const raw of items) {
    const it = raw as Partial<Item>;
    if (it.type === "beginMarkedContentProps" || it.type === "beginMarkedContent") {
      marks.push(it.id ?? "");
      continue;
    }
    if (it.type === "endMarkedContent") {
      marks.pop();
      continue;
    }
    if (typeof it.str !== "string" || !Array.isArray(it.transform)) continue;
    const mc = marks[marks.length - 1] ?? "";
    const x = it.transform[4];
    const y = it.transform[5];
    const h = Math.abs(it.transform[3]) || it.height || 1;
    if (it.str !== "") breakBefore(it.str, mc, y, h);
    if (prev !== null && it.str !== "") {
      const size = Math.max(h, prev.h);
      const dy = Math.abs(y - prev.y);
      // Between two digits (or a digit and its point) a gap may be letter-spacing, up to 0.35 of
      // the height: `letter-spacing: 0.25em` printed 77.531 as "7 7 . 5 3 1" (iteration 2). A
      // number apart from another stands 4.3 heights from it or more (measured 2026-11-08 on the
      // samples and the 48-report set).
      const digits = /[\d.,]$/.test(out) && /^[\d.,]/.test(it.str);
      if (dy > size) {
        // A new line without an end-of-line item: a wrap too, if within one element.
        ended = { mc: prev.mc };
        breakBefore(it.str, mc, y, h);
      } else if (
        dy > 0.3 * size ||
        x - (prev.x + prev.w) > (digits ? 0.35 : 0.15) * size ||
        // A change of size: a subscript set smaller, touching its base (`λ` then `rf`).
        Math.abs(h - prev.h) > 0.2 * size
      ) {
        out += " ";
      }
    }
    out += it.str;
    if (it.str !== "") {
      prev = { x, y, w: it.width ?? 0, h, mc };
      lastMc = mc;
      last = { y, h };
    }
    if (it.hasEOL) {
      // Held until the next item says whether it was a wrap; a second end in a row is a break.
      // The line that ended is the last item that drew text: an empty end-of-line item opens
      // each element (measured), and is no part of the line before it.
      if (ended !== null) out += "\n";
      ended = { mc: lastMc };
      prev = null;
    }
  }
  if (ended !== null) out += "\n";
  return out;
}

/** What {@link readPdf} observes beyond the exported {@link PdfObservations} (kept apart, so that type does not change). */
type PdfDetail = {
  pageTexts: string[];
  /** Images drawn on each page, in page order. */
  imagesPerPage: number[];
  /** Pages with an image cut by the page break (drawn past the page's edge). */
  cutImagePages: Set<number>;
  /** Pages with an image drawn but not seen: under 2 pt on a side, or mostly outside its clip. */
  hiddenImagePages: Set<number>;
  /** Pages with text drawn invisibly (rendering mode 3, or a tenth of full alpha or less). */
  invisibleTextPages: Set<number>;
  /** Pages with text too faint to read against what is behind it (under {@link MIN_CONTRAST}). */
  lowContrastPages: Set<number>;
  /** Pages with text an opaque fill or image painted after it covers, half of it or more. */
  coveredTextPages: Set<number>;
  /** Every image painted, in order: its page and its pixels as pdf.js decodes them. */
  /** Each painted image's pixels; since group 8f also where (its matrix), its clips and alpha. */
  paintedImages: {
    page: number;
    order: number;
    m: number[];
    clips: PdfClip[];
    alpha: number;
    pixels: Pixels | null;
  }[];
  /** Every path painted, in its own coordinates under its transform (task 18 group 8b). */
  vectors: PdfVector[];
  /** Every run of text, its baseline origin, width and size (task 18 group 8b). */
  runs: (PdfRun & { spaces?: number })[];
  /** The lowest contrast of any visible text, for the log (21 = black, 1 = white). */
  lowestContrast: number;
  /** Pages with text too small to read (under {@link MIN_TEXT_PT}). */
  tinyTextPages: Set<number>;
  /** The smallest visible text, in points, for the log. */
  smallestText: number;
  /** Pages where a diagram's title had no caption before the page ended. */
  cutDiagramPages: number[];
};

/**
 * How the VERIFICATION orders two report names (its own, not `sortReportNames`, §9): runs of
 * digits compared as numbers, so member_2 comes before member_10; the rest compared as text,
 * case and accents aside. 0 when a reader could not tell them apart -- either order is right.
 */
function readingOrder(a: string, b: string): number {
  // SkyCiv's member reports first, every other report after them (owner, 2026-11-10: "the
  // 'member_x_report' files are the primary target"; a report of its own is merged last).
  const isMember = (n: string) => /^member_\d+_report\.html?$/i.test(n.replace(/^.*[\\/]/, ""));
  if (isMember(a) !== isMember(b)) return isMember(a) ? -1 : 1;
  const pa = a.split(/(\d+)/);
  const pb = b.split(/(\d+)/);
  for (let k = 0; k < Math.min(pa.length, pb.length); k++) {
    if (k % 2 === 1) {
      // digits: the longer number (leading zeros aside) is the larger
      const x = pa[k].replace(/^0+(?=\d)/, "");
      const y = pb[k].replace(/^0+(?=\d)/, "");
      if (x.length !== y.length) return x.length - y.length;
      if (x !== y) return x < y ? -1 : 1;
    } else {
      const c = pa[k].localeCompare(pb[k], undefined, { sensitivity: "base" });
      if (c !== 0) return c;
    }
  }
  return pa.length - pb.length;
}

/**
 * The lowest contrast against the white page that text may have: WCAG's floor for large text, a
 * floor for "can be read", not its 4.5 for comfort. Well below the lowest the real sets print,
 * 8.6:1 in all three (measured 2026-11-08; logged on every build's `legible:` line); `#eeeeee` is
 * 1.16, `#aaaaaa` 2.3.
 */
const MIN_CONTRAST = 3;
/** The smallest text that may be printed, in points: the samples' smallest is 3.61 (subscripts). */
const MIN_TEXT_PT = 2;

/**
 * Chrome's tagged-PDF structure tree removed, with every object only it reached; returns how many
 * objects went. 🔒 Owner, 2026-11-10 ("Drop it"; "compressing the pdf file is important for the
 * stored size"): the tree is an entry per table, row and cell -- two thirds of a table-heavy
 * report's stored PDF (measured: 22.3 → 7.4 MB on 891 pages of SkyCiv tables; the 13 samples 0.99
 * → 0.83 MB). The cost is a screen reader's table navigation. The verification does not use the
 * tree: the tags it reads (marked content, #93) stay in the page content, and the stored PDF is
 * what it reads. pdf-lib writes every object it holds, reachable or not, so the tree's objects are
 * swept by reachability from the trailer.
 */
/**
 * Every JPEG image in the PDF re-coded losslessly with Huffman tables optimal for its own data
 * ({@link optimizeJpeg}: every coefficient, so every pixel, unchanged -- the image check below
 * compares each one with its source, pixel for pixel). 🔒 Owner, 2026-11-11: the PDF "minimized";
 * "I agree with the recommendation on the JPEG re-optimisation build". Measured on the 36ft model
 * report's screenshots: 21.4 % of their bytes. A stream with any filter besides DCTDecode, or a
 * JPEG the re-coder does not read, is left as it is.
 */
function recodeJpegs(pdf: PDFDocument): { count: number; before: number; after: number } {
  const ctx = pdf.context;
  let count = 0;
  let before = 0;
  let after = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const filter = obj.dict.get(PDFName.of("Filter"));
    const only =
      filter instanceof PDFArray ? (filter.size() === 1 ? filter.get(0) : null) : (filter ?? null);
    if (only?.toString() !== "/DCTDecode") continue;
    const smaller = optimizeJpeg(obj.contents);
    if (smaller === null) continue;
    count++;
    before += obj.contents.length;
    after += smaller.length;
    ctx.assign(ref, PDFRawStream.of(obj.dict, smaller));
  }
  return { count, before, after };
}

/**
 * A full garbage collection between the build's phases, where the runtime offers one (Bun's
 * `Bun.gc`); nothing elsewhere. Measured on the full 36ft model report (2026-11-11): the
 * verification never holds more than 1.5 GB live, but on a machine with memory to spare the engine
 * let garbage pile up to a 16.3 GB peak; collecting at the four phase boundaries brought the peak
 * to 7.7 GB. Node and Deno expose no such hint without a flag; their engine collects harder as it
 * nears its own heap limit, which 1.5 GB live is well under.
 */
function collectGarbage(): void {
  (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true);
}

/**
 * The parts' PDFs as one, their pages in order (roadmap task 19, target 1: Chrome's parts and the
 * native renderer's, each report's checks then reading its own pages). Each part's shared
 * resources are copied once (one copier per part); what the catalog says of the whole document --
 * its language, the viewer preferences -- is taken from the first part that says it. No part's
 * structure tree is carried (the packing drops each page's `StructParents` index into one, as it
 * does for Chrome's whole document). No date is written: the same parts join to the same bytes.
 *
 * In-page links (`href="#…"`) keep working: Chrome names each link's target in the catalog's
 * `/Dests` (`/r1-later [page /XYZ x y zoom]`), which copying pages leaves behind -- every link of a
 * joined Chrome part went dead (T1-3 review). Each part's destinations are carried, their page
 * remapped to its copy; names are unique across parts (the bake prefixes every id `r{i}-`). A
 * destination that cannot be carried -- a page outside its part, a name met twice, a name tree,
 * a link that points at a page object itself (copying it would copy that page again) -- stops
 * the build, named: a dead link in a certified package is not left for a reader to find.
 */
async function joinParts(parts: Uint8Array[]): Promise<{ bytes: Uint8Array; deadLinks: string[] }> {
  /** Every named link target a part's links use: one no part defines is a dead link (round 2). */
  const linkNames = new Set<string>();
  const out = await PDFDocument.create({ updateMetadata: false });
  out.setProducer("s3d-reportcompiler");
  out.setCreator("s3d-reportcompiler");
  const dests = PDFDict.withContext(out.context);
  for (const [n, bytes] of parts.entries()) {
    const part = await PDFDocument.load(bytes, { updateMetadata: false });
    const copier = PDFObjectCopier.for(part.context, out.context);
    for (const key of ["Lang", "ViewerPreferences"].map((k) => PDFName.of(k))) {
      const value = part.catalog.get(key);
      if (value !== undefined && !out.catalog.has(key)) out.catalog.set(key, copier.copy(value));
    }
    const refuse = (what: string): never => {
      throw new Error(`Joining the rendered parts: part ${n + 1} ${what}.`);
    };
    const names = part.catalog.lookup(PDFName.of("Names"));
    if (names instanceof PDFDict && names.has(PDFName.of("Dests"))) {
      refuse("names its link targets in a name tree, which this build does not join");
    }
    const srcPages = part.getPages();
    for (const page of srcPages) {
      const annots = page.node.lookup(PDFName.of("Annots"));
      if (!(annots instanceof PDFArray)) continue;
      for (const a of annots.asArray()) {
        const annot = part.context.lookup(a);
        if (!(annot instanceof PDFDict)) continue;
        const action = annot.lookup(PDFName.of("A"));
        const target =
          annot.get(PDFName.of("Dest")) ??
          (action instanceof PDFDict ? action.get(PDFName.of("D")) : undefined);
        if (target instanceof PDFArray || target instanceof PDFRef) {
          refuse("has a link that points at a page object itself");
        }
        if (target instanceof PDFName) linkNames.add(target.decodeText());
      }
    }
    const copied = await out.copyPages(part, part.getPageIndices());
    const pageOf = new Map(srcPages.map((p, i) => [p.ref.toString(), copied[i].ref]));
    const partDests = part.catalog.lookup(PDFName.of("Dests"));
    if (partDests instanceof PDFDict) {
      for (const [key, value] of partDests.entries()) {
        const looked = part.context.lookup(value);
        const array = looked instanceof PDFDict ? looked.lookup(PDFName.of("D")) : looked;
        const page = array instanceof PDFArray ? array.get(0) : undefined;
        const mapped = page instanceof PDFRef ? pageOf.get(page.toString()) : undefined;
        if (!(array instanceof PDFArray) || mapped === undefined) {
          refuse(`has a link target ${key} that is not one of its pages`);
        }
        if (dests.has(key)) refuse(`names the link target ${key} another part names too`);
        dests.set(
          key,
          out.context.obj([
            mapped as PDFRef,
            ...(array as PDFArray)
              .asArray()
              .slice(1)
              .map((v) => copier.copy(v)),
          ]),
        );
      }
    }
    for (const page of copied) out.addPage(page);
  }
  if (dests.keys().length > 0) out.catalog.set(PDFName.of("Dests"), out.context.register(dests));
  // A link to a target Chrome did not print (`display:none`) is as dead in Chrome's own build:
  // said, not refused.
  const deadLinks = [...linkNames].filter((n) => !dests.has(PDFName.of(n))).sort();
  return { bytes: await out.save({ useObjectStreams: false }), deadLinks };
}

function dropStructureTree(pdf: PDFDocument): number {
  pdf.catalog.delete(PDFName.of("StructTreeRoot"));
  pdf.catalog.delete(PDFName.of("MarkInfo"));
  for (const page of pdf.getPages()) page.node.delete(PDFName.of("StructParents"));
  const ctx = pdf.context;
  const keep = new Set<string>();
  const stack: unknown[] = [ctx.trailerInfo.Root, ctx.trailerInfo.Info];
  while (stack.length > 0) {
    const o = stack.pop();
    if (o instanceof PDFRef) {
      const k = o.toString();
      if (keep.has(k)) continue;
      keep.add(k);
      stack.push(ctx.lookup(o));
    } else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
    else if (o instanceof PDFStream) stack.push(o.dict);
  }
  let dropped = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!keep.has(ref.toString())) {
      ctx.delete(ref);
      dropped++;
    }
  }
  return dropped;
}

/** An SVG element that draws something (looked for outside definitions: `<defs>`, clips …). */
const DRAWS =
  /<(path|rect|circle|ellipse|line|polyline|polygon|text|image|use|foreignObject)(?=[\s/>])/i;

async function readPdf(
  pdfPath: string,
  /** Keep every painted path for the drawing check: only when some report has a drawing. */
  keepVectors: boolean,
): Promise<PdfObservations & PdfDetail> {
  /** Each distinct style a run is drawn in, shared ({@link PdfRunStyle}). */
  const runStyles = new Map<string, PdfRunStyle>();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // `fontExtraProperties`: each font keeps its PostScript name (`Arial-BoldMT`), which says the
  // weight and style Chrome drew a run in (task 18 group 9, measured 2026-11-10); without it
  // pdf.js drops the name.
  const doc = await pdfjs.getDocument({
    data: await rt.readFile(pdfPath),
    fontExtraProperties: true,
  }).promise;
  let openDiagrams = 0;

  // Each page's text, in order, for the per-report check (compareEachReport): kept beside the
  // public observations rather than added to them, so the exported type does not change.
  const obs: PdfObservations & PdfDetail = {
    imagesPerPage: [],
    cutImagePages: new Set(),
    hiddenImagePages: new Set(),
    invisibleTextPages: new Set(),
    lowContrastPages: new Set(),
    coveredTextPages: new Set(),
    paintedImages: [],
    vectors: [],
    runs: [],
    lowestContrast: 21,
    tinyTextPages: new Set(),
    smallestText: Number.POSITIVE_INFINITY,
    cutDiagramPages: [],
    pageTexts: [],
    text: "",
    pages: doc.numPages,
    imagePaints: 0,
    diagramTitlePages: [],
    diagramAxisPages: [],
    headingPages: [],
    blankPages: [],
  };

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);

    // Track drawing as well as text: a page holding only a diagram has no
    // extractable text, and calling that "blank" would fail the build for a
    // page that is perfectly correct.
    let drew = false;
    // The graphics state, as far as these checks need it (class B, 2026-11-08): the transform, to
    // place each image on the page; the text rendering mode and fill alpha, to know text drawn
    // invisibly -- it is still in the text layer, so a value printed in mode 3 or at alpha 0
    // passed the word check unseen.
    // Since iteration 2: the alpha of every enclosing transparency group, multiplied in (an
    // element's `opacity` is a group, its text's own alpha set inside it); and the clipping box,
    // to know an image `overflow: hidden` left mostly unseen.
    type Box = [number, number, number, number];
    // Since group 8b the stroke colour and line width too, for the geometry check.
    type Gs = {
      m: number[];
      mode: number;
      alpha: number;
      fill: number[];
      clip: Box | null;
      stroke: number[];
      lw: number;
      strokeAlpha: number;
      fillShading?: PdfShading;
      strokeShading?: PdfShading;
      fillOther?: string;
      strokeOther?: string;
      // Group 8e: a gradient's alpha, as its own shading (a gradient with stop-opacity).
      fillAlphaShading?: PdfShading;
      strokeAlphaShading?: PdfShading;
      // Group 8g: a pattern's raster, by image id and its matrix to the page.
      fillRaster?: RasterRef;
      strokeRaster?: RasterRef;
      // Group 8h: the soft mask in force (`SMask` set), as its content was recorded.
      smask?: PdfMask;
      // Group 8d: every clip in force, as polygons on the page; the line cap, join, miter limit.
      clips: PdfClip[];
      cap: number;
      join: number;
      miter: number;
    };
    const stack: Gs[] = [];
    const groupAlpha: number[] = [1];
    let gs: Gs = {
      m: [1, 0, 0, 1, 0, 0],
      mode: 0,
      alpha: 1,
      fill: [0, 0, 0],
      clip: null,
      stroke: [0, 0, 0],
      lw: 1,
      strokeAlpha: 1,
      clips: [],
      cap: 0,
      join: 0,
      miter: 10,
    };
    let clipPending = false;
    let clipEvenOdd = false;
    /** A pattern's raster found while reading its paint (group 8g), handed to the graphics state. */
    let rasterPending: RasterRef | null = null;
    /** The paths painted with a pattern's raster, whose pixels are fetched after the walk. */
    const rastersToFetch: ({ at: number; as: "fill" | "stroke" } & RasterRef)[] = [];
    // Group 8h: soft masks. A group with one is a mask's DEFINITION: what it paints is the mask,
    // not paint a reader sees; `SMask` set in the graphics state then puts the last one defined
    // over what follows (measured on Chrome's PDFs for an SVG mask, 2026-11-09).
    let groupDepth = 0;
    const defining: { mask: PdfMask; depth: number }[] = [];
    let lastMask: PdfMask | undefined;
    /** Mask images whose pixels are fetched after the walk. */
    const maskImagesToFetch: { item: { pixels: Pixels | null }; id: string }[] = [];
    /**
     * The masks around each group being painted (task 18 8j): a group's result goes through the
     * mask in force when it began, so masks nest -- the effective mask is the chain of them.
     */
    const outerMasks: (PdfMask | undefined)[] = [];
    const effectiveMask = (): PdfMask | undefined => {
      let chain: PdfMask | undefined;
      for (const m of [...outerMasks, gs.smask]) {
        if (m) chain = chain ? { ...m, outer: chain } : m;
      }
      return chain;
    };
    /** Whether some mask of a chain, one with no image, is nothing at every corner and the centre of a box. */
    const maskedAway = (chain: PdfMask | undefined, box: Box): boolean => {
      for (let mask = chain; mask; mask = mask.outer) {
        if (mask.items.some((it) => it.kind !== "fill")) continue;
        const one = { ...mask, outer: undefined };
        if (
          [
            [box[0], box[1]],
            [box[2], box[1]],
            [box[2], box[3]],
            [box[0], box[3]],
            [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
          ].every(([x, y]) => pdfMaskValue(one, x, y) === 0)
        )
          return true;
      }
      return false;
    };
    /** A fill colour as RGB 0-1: pdf.js gives "#rrggbb", or numbers 0-255 or 0-1, or one grey. */
    const rgb = (args: unknown[]): number[] => {
      if (typeof args[0] === "string") {
        const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(args[0]);
        return hex ? hex.slice(1).map((c) => parseInt(c, 16) / 255) : [0, 0, 0];
      }
      const v = args.map(Number);
      const scaled = v.some((c) => c > 1) ? v.map((c) => c / 255) : v;
      return scaled.length === 1 ? [scaled[0], scaled[0], scaled[0]] : scaled.slice(0, 3);
    };
    /**
     * Text's contrast against the white page, as WCAG defines it (1:1 to 21:1), its alpha
     * composited over white first. Since re-check 2 this replaces a test for white: every channel
     * at `0xF0` or more passed `#eeeeee`, as unreadable on a white page (1.16:1).
     */
    // Since group 6 against what is behind the text (`ground`), the white page where nothing is.
    const contrastOn = (fill: number[], alpha: number, ground: number[]) => {
      const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const lum = (rgb: number[]) => {
        const [r, g, b] = rgb.map(lin);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const text = lum(fill.map((c, k) => alpha * c + (1 - alpha) * ground[k]));
      const back = lum(ground);
      return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
    };
    /** Whether a text-show's glyphs draw anything but spaces. */
    const inks = (glyphs: unknown) =>
      Array.isArray(glyphs) &&
      glyphs.some(
        (g) =>
          typeof g === "object" &&
          g !== null &&
          /\S/.test(String((g as { unicode?: string }).unicode ?? "")),
      );
    /** A box under the transform, in page space. */
    const place = (b: Box, m: number[]): Box => {
      const xs = [b[0], b[2]].flatMap((x) => [b[1], b[3]].map((y) => m[0] * x + m[2] * y + m[4]));
      const ys = [b[0], b[2]].flatMap((x) => [b[1], b[3]].map((y) => m[1] * x + m[3] * y + m[5]));
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };
    const meet = (a: Box, b: Box): Box => [
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1]),
      Math.min(a[2], b[2]),
      Math.min(a[3], b[3]),
    ];
    const area = (b: Box) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
    const mul = (a: number[], b: number[]) => [
      a[0] * b[0] + a[1] * b[2],
      a[0] * b[1] + a[1] * b[3],
      a[2] * b[0] + a[3] * b[2],
      a[2] * b[1] + a[3] * b[3],
      a[4] * b[0] + a[5] * b[2] + b[4],
      a[4] * b[1] + a[5] * b[3] + b[5],
    ];
    const [, , pageW, pageH] = page.view as number[];
    const ops = await page.getOperatorList();
    let imagesHere = 0;
    const SHOW_TEXT = new Set([
      pdfjs.OPS.showText,
      pdfjs.OPS.showSpacedText,
      pdfjs.OPS.nextLineShowText,
      pdfjs.OPS.nextLineSetSpacingShowText,
    ]);
    // What stands behind text and what is drawn over it (task 18 item 4): every filled rectangle
    // and image, and every visible text show, each with its box on the page and its paint order.
    // Since group 8a any filled SHAPE, not only a rectangle: its outline as polygons on the page
    // (curves flattened), with its fill rule; a rectangle or an image is one polygon. A curve
    // over text was neither cover nor background.
    type Paint = {
      order: number;
      box: Box;
      fill: number[];
      alpha: number;
      image?: string;
      /** An image's matrix and the clips in force (group 8f). */
      m?: number[];
      clips?: PdfClip[];
      polygons: number[][][];
      evenOdd: boolean;
      clip: Box | null;
    };
    const paints: Paint[] = [];
    /** Each image's whole box (not clipped): where its pixels are on the page. */
    const imageBoxes = new Map<string, Box>();
    const shows: {
      order: number;
      box: Box;
      fill: number[];
      alpha: number;
      /** Group 9: where its first glyph stands on the page, its font's id, its render mode. */
      origin: number[];
      /** Where its advance ends on the page: a text item pdf.js cut out of it starts in between. */
      end: number[];
      font: string;
      mode: number;
      /** Its glyphs' text: where it begins in an item pdf.js joined from several shows. */
      text: string;
    }[] = [];
    let fontId = "";
    // The text state: the text matrix and line matrix, the font size, the leading.
    let tm = [1, 0, 0, 1, 0, 0];
    let tlm = [1, 0, 0, 1, 0, 0];
    let fontSize = 1;
    let leading = 0;
    const matrixOf = (args: unknown[]) => {
      const src = (args.length === 1 ? args[0] : args) as ArrayLike<number>;
      return Array.from({ length: 6 }, (_, k) => Number(src[k]));
    };
    const moveText = (tx: number, ty: number) => {
      tlm = mul([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm;
    };
    /**
     * A path's outline as polygons on the page: pdf.js 6 gives its commands and points as numbers
     * (moveTo 0 x y, lineTo 1 x y, curveTo 2 x1 y1 x2 y2 x y, quadraticCurveTo 3 x1 y1 x y,
     * closePath 4), in the space of the transform `m`; a curve is flattened into 8 segments.
     */
    const outline = (data: unknown, m: number[]): number[][][] => {
      const d = Array.from(((Array.isArray(data) ? data[0] : data) ?? []) as ArrayLike<number>);
      const at = (x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      const polygons: number[][][] = [];
      let current: number[][] = [];
      let [cx, cy] = [0, 0];
      for (let k = 0; k < d.length;) {
        const op = d[k++];
        if (op === 0) {
          if (current.length > 1) polygons.push(current);
          [cx, cy] = [d[k++], d[k++]];
          current = [at(cx, cy)];
        } else if (op === 1) {
          [cx, cy] = [d[k++], d[k++]];
          current.push(at(cx, cy));
        } else if (op === 2 || op === 3) {
          const pts = d.slice(k, k + (op === 2 ? 6 : 4));
          k += op === 2 ? 6 : 4;
          const [x0, y0] = [cx, cy];
          for (let s = 1; s <= 8; s++) {
            const t = s / 8;
            const u = 1 - t;
            const x =
              op === 2
                ? u * u * u * x0 +
                  3 * u * u * t * pts[0] +
                  3 * u * t * t * pts[2] +
                  t * t * t * pts[4]
                : u * u * x0 + 2 * u * t * pts[0] + t * t * pts[2];
            const y =
              op === 2
                ? u * u * u * y0 +
                  3 * u * u * t * pts[1] +
                  3 * u * t * t * pts[3] +
                  t * t * t * pts[5]
                : u * u * y0 + 2 * u * t * pts[1] + t * t * pts[3];
            current.push(at(x, y));
          }
          [cx, cy] = op === 2 ? [pts[4], pts[5]] : [pts[2], pts[3]];
        } else if (op === 4) {
          if (current.length > 1) polygons.push(current);
          current = [current[0] ?? at(cx, cy)];
        } else break;
      }
      if (current.length > 1) polygons.push(current);
      return polygons;
    };
    const FILLS = new Set([
      pdfjs.OPS.fill,
      pdfjs.OPS.eoFill,
      pdfjs.OPS.fillStroke,
      pdfjs.OPS.eoFillStroke,
      pdfjs.OPS.closeFillStroke,
      pdfjs.OPS.closeEOFillStroke,
    ]);
    const STROKES = new Set([
      pdfjs.OPS.stroke,
      pdfjs.OPS.closeStroke,
      pdfjs.OPS.fillStroke,
      pdfjs.OPS.eoFillStroke,
      pdfjs.OPS.closeFillStroke,
      pdfjs.OPS.closeEOFillStroke,
    ]);
    /** A path's polylines in its OWN coordinates (pdf.js 6 commands), closures kept, curves in 16. */
    const ownLines = (data: unknown): Polyline[] => {
      const d = Array.from(((Array.isArray(data) ? data[0] : data) ?? []) as ArrayLike<number>);
      const lines: Polyline[] = [];
      let line: number[][] = [];
      let [cx, cy] = [0, 0];
      const flush = (closed: boolean) => {
        if (line.length > 1 || (closed && line.length > 0)) lines.push({ points: line, closed });
        line = [];
      };
      for (let k = 0; k < d.length;) {
        const op = d[k++];
        if (op === 0) {
          flush(false);
          [cx, cy] = [d[k++], d[k++]];
          line = [[cx, cy]];
        } else if (op === 1) {
          [cx, cy] = [d[k++], d[k++]];
          line.push([cx, cy]);
        } else if (op === 2 || op === 3) {
          const q = d.slice(k, k + (op === 2 ? 6 : 4));
          k += op === 2 ? 6 : 4;
          const [x0, y0] = [cx, cy];
          for (let s = 1; s <= 16; s++) {
            const t = s / 16;
            const u = 1 - t;
            line.push(
              op === 2
                ? [
                    u * u * u * x0 + 3 * u * u * t * q[0] + 3 * u * t * t * q[2] + t * t * t * q[4],
                    u * u * u * y0 + 3 * u * u * t * q[1] + 3 * u * t * t * q[3] + t * t * t * q[5],
                  ]
                : [
                    u * u * x0 + 2 * u * t * q[0] + t * t * q[2],
                    u * u * y0 + 2 * u * t * q[1] + t * t * q[3],
                  ],
            );
          }
          [cx, cy] = op === 2 ? [q[4], q[5]] : [q[2], q[3]];
        } else if (op === 4) {
          const first = line[0];
          flush(true);
          if (first) [cx, cy] = first;
          line = [[cx, cy]];
        } else break;
      }
      flush(false);
      return lines;
    };
    ops.fnArray.forEach((fn: number, i: number) => {
      const args = ops.argsArray[i] as unknown[];
      if (fn === pdfjs.OPS.beginText) {
        tm = [1, 0, 0, 1, 0, 0];
        tlm = tm;
      } else if (fn === pdfjs.OPS.setTextMatrix) {
        tm = matrixOf(args);
        tlm = tm;
      } else if (fn === pdfjs.OPS.moveText) moveText(Number(args[0]), Number(args[1]));
      else if (fn === pdfjs.OPS.setLeadingMoveText) {
        leading = -Number(args[1]);
        moveText(Number(args[0]), Number(args[1]));
      } else if (fn === pdfjs.OPS.setLeading) leading = Number(args[0]);
      else if (fn === pdfjs.OPS.nextLine) moveText(0, -leading);
      else if (fn === pdfjs.OPS.setFont) {
        fontSize = Math.abs(Number(args[1])) || 1;
        fontId = String(args[0]);
      }
      if (fn === pdfjs.OPS.save) stack.push({ ...gs });
      else if (fn === pdfjs.OPS.restore) gs = stack.pop() ?? gs;
      else if (fn === pdfjs.OPS.transform) gs = { ...gs, m: mul(args as number[], gs.m) };
      else if (fn === pdfjs.OPS.setTextRenderingMode) gs = { ...gs, mode: Number(args[0]) };
      else if (fn === pdfjs.OPS.setFillRGBColor || fn === pdfjs.OPS.setFillGray) {
        gs = {
          ...gs,
          fill: rgb(args),
          fillShading: undefined,
          fillAlphaShading: undefined,
          fillOther: undefined,
          fillRaster: undefined,
        };
      } else if (fn === pdfjs.OPS.setStrokeRGBColor || fn === pdfjs.OPS.setStrokeGray) {
        gs = {
          ...gs,
          stroke: rgb(args),
          strokeShading: undefined,
          strokeAlphaShading: undefined,
          strokeOther: undefined,
          strokeRaster: undefined,
        };
      } else if (fn === pdfjs.OPS.setFillColorN || fn === pdfjs.OPS.setStrokeColorN) {
        // A pattern paint (task 18 group 8b): Chrome paints an SVG gradient as a shading pattern,
        // its definition in pdf.js's objects, its matrix to the page; a gradient with transparent
        // stops as a tiling pattern (measured), named so the comparison can say so.
        const stroke = fn === pdfjs.OPS.setStrokeColorN;
        let shading: PdfShading | undefined;
        let alphaShading: PdfShading | undefined;
        let other: string | undefined;
        /** A shading pdf.js holds by id, under a matrix to the page; undefined when it does not. */
        const shadingOf = (id: string, matrix: number[]): PdfShading | undefined => {
          const store = id.startsWith("g_") ? page.commonObjs : page.objs;
          try {
            const ir = store.get(id) as unknown;
            return Array.isArray(ir) ? { ir, matrix } : undefined;
          } catch {
            return undefined;
          }
        };
        const matrixOfArg = (a: unknown) =>
          Array.from((a ?? [1, 0, 0, 1, 0, 0]) as ArrayLike<number>);
        if (args[0] === "Shading") {
          shading = shadingOf(String(args[1]), matrixOfArg(args[2]));
          if (!shading) other = "a shading pdf.js did not give";
        } else if (args[0] === "TilingPattern") {
          // Group 8e: an SVG gradient with stop-opacity, as Chrome writes it (measured 2026-11-09):
          // a tiling pattern holding a LUMINOSITY soft-mask group filled with one shading (the
          // alpha), then -- the mask set -- the colour shading filled. Read as those two shadings,
          // the pattern's matrix multiplied in; any other tiling pattern stays named, unread.
          const ir = args[2] as { fnArray: number[]; argsArray: unknown[][] } | undefined;
          const pm = matrixOfArg(args[3]);
          let inMask = false;
          let maskSet = false;
          let current: { id: string; matrix: number[] } | null = null;
          const filled: { id: string; matrix: number[]; mask: boolean }[] = [];
          let strange = !ir;
          ir?.fnArray.forEach((f, k) => {
            const a = ir.argsArray[k] ?? [];
            if (f === pdfjs.OPS.beginGroup) {
              const smask = (a[0] as { smask?: { subtype?: string } } | undefined)?.smask;
              if (smask?.subtype === "Luminosity" && !inMask && !maskSet) inMask = true;
              else strange = true;
            } else if (f === pdfjs.OPS.endGroup) {
              if (!inMask) strange = true;
              inMask = false;
            } else if (f === pdfjs.OPS.setGState) {
              for (const [key, value] of (a[0] as [string, unknown][]) ?? []) {
                if (key === "SMask") maskSet = value === true;
                else if (key !== "ca" && key !== "CA" && key !== "BM") strange = true;
              }
            } else if (f === pdfjs.OPS.setFillColorN || f === pdfjs.OPS.setStrokeColorN) {
              if (a[0] !== "Shading") strange = true;
              else if (f === pdfjs.OPS.setFillColorN)
                current = { id: String(a[1]), matrix: matrixOfArg(a[2]) };
            } else if (f === pdfjs.OPS.constructPath) {
              if (FILLS.has(Number(a[0]))) {
                if (current) filled.push({ ...current, mask: inMask });
                else strange = true;
              } else if (Number(a[0]) !== pdfjs.OPS.endPath) strange = true;
            } else if (
              f !== pdfjs.OPS.paintFormXObjectBegin &&
              f !== pdfjs.OPS.paintFormXObjectEnd &&
              f !== pdfjs.OPS.save &&
              f !== pdfjs.OPS.restore &&
              f !== pdfjs.OPS.clip &&
              f !== pdfjs.OPS.eoClip
            ) {
              strange = true;
            }
          });
          const mask = filled.filter((x) => x.mask);
          const colour = filled.filter((x) => !x.mask);
          if (!strange && mask.length === 1 && colour.length === 1 && maskSet) {
            alphaShading = shadingOf(mask[0].id, mul(mask[0].matrix, pm));
            shading = shadingOf(colour[0].id, mul(colour[0].matrix, pm));
          }
          // Group 8g: an SVG <pattern>, as Chrome writes it (measured 2026-11-09): the tiling
          // pattern holds only image paints -- the pattern rasterised over the drawing's whole
          // viewport at a pixel a point, and one of no height that paints nothing. Kept as that one
          // image under its matrix to the page; its pixels are fetched after the walk.
          let rasterAt: RasterRef | null = null;
          if (!shading && ir) {
            const inner: number[][] = [];
            let cm = [1, 0, 0, 1, 0, 0];
            const images: { id: string; m: number[] }[] = [];
            let odd = false;
            ir.fnArray.forEach((f, k) => {
              const a = ir.argsArray[k] ?? [];
              if (f === pdfjs.OPS.save) inner.push(cm);
              else if (f === pdfjs.OPS.restore) cm = inner.pop() ?? cm;
              else if (f === pdfjs.OPS.transform) cm = mul(a as number[], cm);
              else if (f === pdfjs.OPS.paintImageXObject)
                images.push({ id: String(a[0]), m: mul(cm, pm) });
              else if (f === pdfjs.OPS.setGState) {
                for (const [key, value] of (a[0] as [string, unknown][]) ?? []) {
                  if (!["ca", "CA", "BM"].includes(key) && !(key === "SMask" && value === false))
                    odd = true;
                }
              } else if (
                f !== pdfjs.OPS.setFillRGBColor &&
                f !== pdfjs.OPS.setStrokeRGBColor &&
                f !== pdfjs.OPS.dependency
              ) {
                odd = true;
              }
            });
            // The companion "of no height" is not exactly none (its height rounds to 0.000): it
            // paints under a square point, where the raster covers thousands.
            const seen = images.filter((x) => Math.abs(x.m[0] * x.m[3] - x.m[1] * x.m[2]) >= 1);
            // with the pattern's matrix and step: it repeats (feTile, task 18 8k)
            const step = [Number(args[5]), Number(args[6])];
            if (!odd && seen.length === 1)
              rasterAt = {
                ...seen[0],
                ...(step.every((s) => s > 0) ? { tile: { pm, step } } : {}),
              };
          }
          if (rasterAt) {
            other = undefined;
            rasterPending = rasterAt;
          } else if (!shading || !alphaShading) {
            shading = undefined;
            alphaShading = undefined;
            other = "a TilingPattern paint";
          }
        } else other = `a ${String(args[0])} paint`;
        const raster = rasterPending ?? undefined;
        rasterPending = null;
        gs = stroke
          ? {
              ...gs,
              strokeShading: shading,
              strokeAlphaShading: alphaShading,
              strokeOther: other,
              strokeRaster: raster,
            }
          : {
              ...gs,
              fillShading: shading,
              fillAlphaShading: alphaShading,
              fillOther: other,
              fillRaster: raster,
            };
      } else if (fn === pdfjs.OPS.setLineWidth) {
        gs = { ...gs, lw: Number(args[0]) };
      } else if (fn === pdfjs.OPS.setGState) {
        for (const [key, value] of (args[0] as [string, unknown][]) ?? []) {
          if (key === "ca") gs = { ...gs, alpha: Number(value) };
          if (key === "LW") gs = { ...gs, lw: Number(value) };
          if (key === "CA") gs = { ...gs, strokeAlpha: Number(value) };
          if (key === "LC") gs = { ...gs, cap: Number(value) };
          if (key === "LJ") gs = { ...gs, join: Number(value) };
          if (key === "ML") gs = { ...gs, miter: Number(value) };
          // A mask set, or cleared -- inside a mask's own definition it is that mask's business.
          if (key === "SMask" && defining.length === 0)
            gs = { ...gs, smask: value === false ? undefined : lastMask };
        }
      } else if (fn === pdfjs.OPS.setLineCap) {
        gs = { ...gs, cap: Number(args[0]) };
      } else if (fn === pdfjs.OPS.setLineJoin) {
        gs = { ...gs, join: Number(args[0]) };
      } else if (fn === pdfjs.OPS.setMiterLimit) {
        gs = { ...gs, miter: Number(args[0]) };
      } else if (fn === pdfjs.OPS.beginGroup) {
        groupAlpha.push(groupAlpha[groupAlpha.length - 1] * gs.alpha);
        groupDepth++;
        // the mask in force goes over the group's result; inside it, none yet (PDF 32000 11.6.4)
        outerMasks.push(gs.smask);
        gs = { ...gs, smask: undefined };
        const group = args[0] as {
          smask?: { subtype?: string; backdrop?: unknown; transferMap?: ArrayLike<number> } | null;
        } | null;
        if (group?.smask) {
          const t = group.smask.transferMap;
          defining.push({
            mask: {
              subtype: group.smask.subtype === "Luminosity" ? "Luminosity" : "Alpha",
              transfer: t ? Array.from({ length: 256 }, (_, k) => Number(t[k] ?? k)) : undefined,
              items: [],
            },
            depth: groupDepth,
          });
        }
      } else if (fn === pdfjs.OPS.endGroup) {
        if (groupAlpha.length > 1) groupAlpha.pop();
        if (defining.length > 0 && defining[defining.length - 1].depth === groupDepth)
          lastMask = defining.pop()?.mask;
        groupDepth = Math.max(0, groupDepth - 1);
        if (outerMasks.length > 0) gs = { ...gs, smask: outerMasks.pop() };
      } else if (fn === pdfjs.OPS.clip || fn === pdfjs.OPS.eoClip) {
        clipPending = true; // pdf.js gives the clip before the path it clips to
        clipEvenOdd = fn === pdfjs.OPS.eoClip;
      } else if (SHOW_TEXT.has(fn)) {
        if (fn === pdfjs.OPS.nextLineShowText || fn === pdfjs.OPS.nextLineSetSpacingShowText) {
          moveText(0, -leading);
        }
        const glyphs = (fn === pdfjs.OPS.nextLineSetSpacingShowText ? args[2] : args[0]) as unknown;
        // The show's width in text space: glyph widths are thousandths of the font size; a number
        // in a spaced show moves the next glyph back by as many thousandths.
        const width = Array.isArray(glyphs)
          ? glyphs.reduce(
              (w: number, g) =>
                w +
                (typeof g === "number"
                  ? -g / 1000
                  : Number((g as { width?: number } | null)?.width ?? 0) / 1000) *
                  fontSize,
              0,
            )
          : 0;
        // Text inside a mask's definition, or under a mask that is nothing, is not seen (Chrome
        // draws masked content once under nothing, then again under the mask, measured).
        const textBox = place([0, -0.2 * fontSize, width, 0.8 * fontSize], mul(tm, gs.m));
        if (inks(glyphs) && defining.length === 0 && !maskedAway(effectiveMask(), textBox)) {
          // Faint is invisible: at a tenth of full alpha or less (text is drawn at 0.87).
          const alpha = gs.alpha * groupAlpha[groupAlpha.length - 1];
          const hidden = gs.mode % 4 === 3 || alpha <= 0.1;
          if (hidden) obs.invisibleTextPages.add(p);
          else {
            // Its box: the advance across, from a fifth below the baseline to four fifths above.
            const box = place([0, -0.2 * fontSize, width, 0.8 * fontSize], mul(tm, gs.m));
            const om = mul(tm, gs.m);
            const em = mul([1, 0, 0, 1, width, 0], om);
            shows.push({
              order: i,
              box,
              fill: gs.fill,
              alpha,
              origin: [om[4], om[5]],
              end: [em[4], em[5]],
              font: fontId,
              mode: gs.mode,
              text: Array.isArray(glyphs)
                ? glyphs
                    .map((g) =>
                      typeof g === "object" && g !== null
                        ? String((g as { unicode?: string }).unicode ?? "")
                        : "",
                    )
                    .join("")
                : "",
            });
          }
        }
        tm = mul([1, 0, 0, 1, width, 0], tm);
      } else if (fn === pdfjs.OPS.paintImageXObject && defining.length > 0) {
        // The mask's own content (group 8h): Chrome writes a luminance mask as an image of it.
        const item = { kind: "image" as const, m: gs.m, pixels: null as Pixels | null };
        defining[defining.length - 1].mask.items.push(item);
        maskImagesToFetch.push({ item, id: String(args[0]) });
      } else if (
        fn === pdfjs.OPS.paintImageXObject &&
        maskedAway(effectiveMask(), place([0, 0, 1, 1], gs.m))
      ) {
        // painted under a mask that is nothing: not seen
      } else if (fn === pdfjs.OPS.paintImageXObject) {
        obs.imagePaints++;
        imagesHere++;
        drew = true;
        // The image is the unit square under the transform. One that runs past the page's edge
        // is cut by the page break: the whole image is drawn on each page and each shows part.
        // A count could not see it when a lost image elsewhere made the totals agree (class B).
        const box = place([0, 0, 1, 1], gs.m);
        if (box[1] < -1 || box[3] > pageH + 1 || box[0] < -1 || box[2] > pageW + 1) {
          obs.cutImagePages.add(p);
        }
        // Drawn, but not seen: under 2 pt on a side, or less than half inside its clip.
        const seen = gs.clip === null ? box : meet(box, gs.clip);
        if (box[2] - box[0] < 2 || box[3] - box[1] < 2 || area(seen) < 0.5 * area(box)) {
          obs.hiddenImagePages.add(p);
        }
        paints.push({
          order: i,
          box: seen,
          fill: [1, 1, 1],
          alpha: gs.alpha * groupAlpha[groupAlpha.length - 1],
          image: String(args[0]),
          m: gs.m,
          clips: gs.clips,
          polygons: [outline([[0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 4]], gs.m)[0]],
          evenOdd: false,
          clip: gs.clip,
        });
        imageBoxes.set(String(args[0]), box);
      } else if (fn === pdfjs.OPS.constructPath) {
        drew = true;
        const minMax = args[2] as ArrayLike<number> | null | undefined;
        const pathBox =
          minMax && minMax.length === 4
            ? place([minMax[0], minMax[1], minMax[2], minMax[3]], gs.m)
            : null;
        // Not paint a reader sees: a mask's own content (kept as the mask's), or a path under a
        // mask that is nothing (group 8h).
        const unseen =
          !clipPending &&
          (defining.length > 0 || (pathBox !== null && maskedAway(effectiveMask(), pathBox)));
        if (!clipPending && defining.length > 0 && FILLS.has(Number(args[0]))) {
          const op = Number(args[0]);
          defining[defining.length - 1].mask.items.push({
            kind: "fill",
            polygons: outline(args[1], gs.m),
            evenOdd:
              op === pdfjs.OPS.eoFill ||
              op === pdfjs.OPS.eoFillStroke ||
              op === pdfjs.OPS.closeEOFillStroke,
            colour: gs.fill,
            alpha: gs.alpha,
          });
        }
        if (clipPending && minMax && minMax.length === 4) {
          const box = place([minMax[0], minMax[1], minMax[2], minMax[3]], gs.m);
          gs = {
            ...gs,
            clip: gs.clip === null ? box : meet(gs.clip, box),
            clips: [...gs.clips, { polygons: outline(args[1], gs.m), evenOdd: clipEvenOdd }],
          };
        } else if (unseen) {
          // nothing recorded: see above
        } else if (FILLS.has(Number(args[0])) && minMax && minMax.length === 4) {
          // A filled shape: a background, a band, a box, a curve -- inside its clip.
          const box = place([minMax[0], minMax[1], minMax[2], minMax[3]], gs.m);
          const op = Number(args[0]);
          paints.push({
            order: i,
            box: gs.clip === null ? box : meet(box, gs.clip),
            fill: gs.fill,
            alpha: gs.alpha * groupAlpha[groupAlpha.length - 1],
            polygons: outline(args[1], gs.m),
            evenOdd:
              op === pdfjs.OPS.eoFill ||
              op === pdfjs.OPS.eoFillStroke ||
              op === pdfjs.OPS.closeEOFillStroke,
            clip: gs.clip,
          });
        }
        // Every painted path, in its own coordinates under its transform, for the geometry check
        // (task 18 group 8b): Chrome writes an SVG shape in the shape's own coordinates.
        const op = Number(args[0]);
        const fills = FILLS.has(op);
        const strokes = STROKES.has(op);
        // Kept only when a report has a drawing to compare them with: the drawing check is their
        // one reader (the cover and contrast checks run per page, above). The full 36ft report,
        // which has none, held ~900,000 of them (2026-11-11).
        if (keepVectors && !clipPending && !unseen && (fills || strokes)) {
          // A pattern paint stands in place of the colour (the colour last set is stale under it).
          const fillPattern =
            gs.fillShading !== undefined ||
            gs.fillOther !== undefined ||
            gs.fillRaster !== undefined;
          const strokePattern =
            gs.strokeShading !== undefined ||
            gs.strokeOther !== undefined ||
            gs.strokeRaster !== undefined;
          if (fills && gs.fillRaster)
            rastersToFetch.push({ at: obs.vectors.length, as: "fill", ...gs.fillRaster });
          if (strokes && gs.strokeRaster)
            rastersToFetch.push({ at: obs.vectors.length, as: "stroke", ...gs.strokeRaster });
          obs.vectors.push({
            page: p,
            order: i,
            fill: fills && !fillPattern ? gs.fill : null,
            stroke: strokes && !strokePattern ? gs.stroke : null,
            lineWidth: gs.lw,
            fillAlpha: gs.alpha * groupAlpha[groupAlpha.length - 1],
            strokeAlpha: gs.strokeAlpha * groupAlpha[groupAlpha.length - 1],
            lines: ownLines(args[1]),
            m: gs.m,
            clips: gs.clips,
            evenOdd:
              op === pdfjs.OPS.eoFill ||
              op === pdfjs.OPS.eoFillStroke ||
              op === pdfjs.OPS.closeEOFillStroke,
            cap: gs.cap,
            join: gs.join,
            miter: gs.miter,
            ...(effectiveMask() ? { mask: effectiveMask() } : {}),
            ...(fills && gs.fillShading ? { fillShading: gs.fillShading } : {}),
            ...(fills && gs.fillAlphaShading ? { fillAlphaShading: gs.fillAlphaShading } : {}),
            ...(strokes && gs.strokeAlphaShading
              ? { strokeAlphaShading: gs.strokeAlphaShading }
              : {}),
            ...(fills && gs.fillOther ? { fillOther: gs.fillOther } : {}),
            ...(strokes && gs.strokeShading ? { strokeShading: gs.strokeShading } : {}),
            ...(strokes && gs.strokeOther ? { strokeOther: gs.strokeOther } : {}),
          });
        }
        clipPending = false;
      }
    });
    obs.imagesPerPage.push(imagesHere);
    // Each mask's image, its pixels now (group 8h).
    for (const { item, id } of maskImagesToFetch) item.pixels = await pdfImage(page, id);
    // Each pattern's raster, its pixels now (group 8g): the walk above could not wait for them.
    for (const r of rastersToFetch) {
      const pixels = await pdfImage(page, r.id);
      const v = obs.vectors[r.at];
      const raster = { m: r.m, pixels, ...(r.tile ? { tile: r.tile } : {}) };
      if (r.as === "fill") v.fillRaster = raster;
      else v.strokeRaster = raster;
    }
    // Each painted image's pixels, in paint order, for the pixel check (task 18 item 5).
    for (const q of paints) {
      if (q.image !== undefined)
        obs.paintedImages.push({
          page: p,
          order: q.order,
          m: q.m ?? [1, 0, 0, 1, 0, 0],
          clips: q.clips ?? [],
          alpha: q.alpha,
          pixels: await pdfImage(page, q.image),
        });
    }

    // Each visible text show against what is actually behind it, and anything drawn over it
    // (task 18 item 4). Against the white page only, white text on a dark band FAILED a correct
    // page and grey on grey (#777 on #888, 4.5:1 against white) PASSED unreadable; and text
    // under an opaque box was still in the text layer, so every check found it.
    const pixels = new Map<
      string,
      { width: number; height: number; kind: number; data: Uint8ClampedArray } | null
    >();
    const imageColour = async (name: string, at: Box): Promise<number[] | null> => {
      if (!pixels.has(name)) {
        const store = name.startsWith("g_") ? page.commonObjs : page.objs;
        const img = await new Promise<unknown>((resolve) => store.get(name, resolve)).catch(
          () => null,
        );
        const i = img as {
          width?: number;
          height?: number;
          kind?: number;
          data?: Uint8ClampedArray;
        } | null;
        pixels.set(name, i?.data && i.width && i.height ? (i as never) : null);
      }
      const img = pixels.get(name);
      const box = imageBoxes.get(name);
      if (!img || !box) return null;
      // The text box's part of the image, in pixels (an image is drawn upright, row 0 at its top).
      const px = (x: number) => Math.floor(((x - box[0]) / (box[2] - box[0])) * img.width);
      const py = (y: number) => Math.floor(((box[3] - y) / (box[3] - box[1])) * img.height);
      const [x0, x1] = [Math.max(0, px(at[0])), Math.min(img.width - 1, px(at[2]))];
      const [y0, y1] = [Math.max(0, py(at[3])), Math.min(img.height - 1, py(at[1]))];
      const channels = img.kind === 3 ? 4 : img.kind === 2 ? 3 : 0;
      if (channels === 0 || x1 < x0 || y1 < y0) return null;
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const k = (y * img.width + x) * channels;
          const a = channels === 4 ? img.data[k + 3] / 255 : 1;
          for (let c = 0; c < 3; c++) sum[c] += (a * img.data[k + c]) / 255 + (1 - a);
          n++;
        }
      }
      return sum.map((s) => s / n);
    };
    const contains = (outer: Box, x: number, y: number) =>
      x >= outer[0] && x <= outer[2] && y >= outer[1] && y <= outer[3];
    /** Whether a paint covers a point: inside its clip, and inside its outline by its fill rule. */
    const paintsAt = (q: Paint, x: number, y: number) => {
      if (!contains(q.box, x, y) || (q.clip !== null && !contains(q.clip, x, y))) return false;
      let winding = 0;
      let crossings = 0;
      for (const poly of q.polygons) {
        for (let k = 0; k < poly.length; k++) {
          const [ax, ay] = poly[k];
          const [bx, by] = poly[(k + 1) % poly.length];
          if (ay <= y !== by <= y) {
            const xi = ax + ((y - ay) / (by - ay)) * (bx - ax);
            if (xi > x) {
              crossings++;
              winding += by > ay ? 1 : -1;
            }
          }
        }
      }
      return q.evenOdd ? crossings % 2 === 1 : winding !== 0;
    };
    /** How much of a box a paint covers: the share of a 7 by 3 grid of points inside it. */
    const share = (q: Paint, b: Box) => {
      let n = 0;
      for (let i = 0; i < 7; i++) {
        for (let j = 0; j < 3; j++) {
          const x = b[0] + ((i + 0.5) / 7) * (b[2] - b[0]);
          const y = b[1] + ((j + 0.5) / 3) * (b[3] - b[1]);
          if (paintsAt(q, x, y)) n++;
        }
      }
      return n / 21;
    };
    for (const s of shows) {
      const cx = (s.box[0] + s.box[2]) / 2;
      const cy = (s.box[1] + s.box[3]) / 2;
      // Behind it: the paints before it that hold its centre, the latest on top -- each laid over
      // the one under it by its alpha, from the white page up.
      let ground = [1, 1, 1];
      for (const q of paints) {
        if (q.order > s.order || !paintsAt(q, cx, cy)) continue;
        const colour = q.image === undefined ? q.fill : await imageColour(q.image, s.box);
        if (colour === null) continue;
        ground = ground.map((g, c) => q.alpha * colour[c] + (1 - q.alpha) * g);
      }
      const c = contrastOn(s.fill, s.alpha, ground);
      obs.lowestContrast = Math.min(obs.lowestContrast, c);
      if (c < MIN_CONTRAST) obs.lowContrastPages.add(p);
      // Over it: an opaque fill or image painted after it, over half of its box or more -- by its
      // outline, so a curve counts and a rectangle's corner does not overreach.
      const covered = paints.some(
        (q) =>
          q.order > s.order &&
          q.alpha >= 0.9 &&
          area(meet(q.box, s.box)) > 0 &&
          share(q, s.box) >= 0.5,
      );
      if (covered && area(s.box) > 0) obs.coveredTextPages.add(p);
    }

    // Items are text runs or marked-content markers; only the former have text.
    // With the marked content, so pageText knows which element each piece is drawn in.
    const items = (await page.getTextContent({ includeMarkedContent: true })).items;
    const text = pageText(items);
    // Runs of text for the labels (task 18 group 8b): items on one baseline, along the run's own
    // direction (a label may be rotated), that touch (a gap under a third of their size). A run's
    // width ends at its last glyph: trailing spaces made "0" 60 units wide.
    // Group 9: each item's font (by its PostScript name) and fill, from the show it was drawn by:
    // the show of its font whose first glyph stands where the item starts. pdf.js items carry
    // no colour; the operator walk above has it.
    const psName = new Map<string, string>();
    const fontName = (id: string) => {
      if (!psName.has(id)) {
        let name: string;
        try {
          const store = id.startsWith("g_") ? page.commonObjs : page.objs;
          name = String((store.get(id) as { name?: unknown } | null)?.name ?? "");
        } catch {
          name = "";
        }
        psName.set(id, name);
      }
      return psName.get(id) ?? "";
    };
    /**
     * Each piece of a text item and the style its show draws it in. The item starts in the show
     * of its font on whose baseline, between its start and its end, it starts: pdf.js cuts a show
     * into items at a wide space, and trims a leading one, so an item need not start where its show
     * does ("(Library)", measured 2026-11-10). And pdf.js JOINS shows drawn edge to edge in one font
     * into one item: a blue "Section Name:" and the black value after it came out as one item, and
     * the value was judged blue (2026-11-11, the native renderer's first member report; Chrome
     * could join them as well) -- so every later show of the font that starts within the item on
     * its baseline starts a piece of its own, where its text begins in the item's.
     */
    const piecesOf = (
      font: string,
      t: number[],
      str: string,
      width: number,
    ): { at: number; style: PdfRunStyle | null }[] => {
      const [a, b, c, d, x, y] = t;
      const len = Math.hypot(a, b) || 1;
      // Its size across the baseline (a slant lengthens the up axis), and how far it leans.
      const size = Math.abs(a * d - b * c) / len;
      const skew = (a * c + b * d) / (len * (Math.hypot(c, d) || 1));
      const [ux, uy] = [a / len, b / len];
      let best: (typeof shows)[number] | null = null;
      let near = 0.05 * size;
      for (const s of shows) {
        if (s.font !== font) continue;
        const [ax, ay] = s.origin;
        const [bx, by] = s.end;
        const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
        const t = len2 > 0 ? ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2 : 0;
        if (t < -0.001 || t > 1.001) continue;
        const d = Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y);
        if (d <= near) {
          best = s;
          near = d;
        }
      }
      if (!best) return [{ at: 0, style: null }];
      const styleOfShow = (s: (typeof shows)[number]): PdfRunStyle => {
        // One object per distinct style, shared by every run drawn in it (2026-11-11: one per
        // run, the full 36ft report's 2.3 M runs held millions of copies of a handful of styles).
        const font2 = fontName(s.font);
        const key = `${font2}|${s.fill.join(",")}|${s.alpha}|${s.mode}|${size}|${skew}`;
        let shared = runStyles.get(key);
        if (!shared) {
          shared = { font: font2, fill: s.fill, alpha: s.alpha, mode: s.mode, size, skew };
          runStyles.set(key, shared);
        }
        return shared;
      };
      const pieces = [{ at: 0, style: styleOfShow(best) as PdfRunStyle | null }];
      // The shows after it that start within the item, on its baseline, in drawing order.
      const startOrder = best.order;
      const later = shows
        .filter((s) => {
          if (s.font !== font || s.order <= startOrder) return false;
          const along = (s.origin[0] - x) * ux + (s.origin[1] - y) * uy;
          const across = (s.origin[1] - y) * ux - (s.origin[0] - x) * uy;
          return Math.abs(across) < 0.1 * size && along > 0.01 && along < width - 0.01;
        })
        .sort((p, q) => p.order - q.order);
      let cursor = 1;
      for (const s of later) {
        const own = s.text.replace(/^\s+/, "");
        if (own === "") continue;
        const at = str.indexOf(own, cursor);
        if (at < 0) break;
        pieces.push({ at, style: styleOfShow(s) });
        cursor = at + 1;
      }
      return pieces;
    };
    for (const raw of items) {
      const it = raw as { str?: string; transform?: number[]; width?: number; fontName?: string };
      if (typeof it.str !== "string" || !Array.isArray(it.transform) || it.str === "") continue;
      const [a, b] = it.transform;
      const [x, y] = [it.transform[4], it.transform[5]];
      const size = Math.hypot(it.transform[2], it.transform[3]) || 1;
      const own = /\S/.test(it.str)
        ? piecesOf(String(it.fontName ?? ""), it.transform, it.str, it.width ?? 0)
        : [{ at: 0, style: null }];
      const len = Math.hypot(a, b) || 1;
      const [dx, dy] = [a / len, b / len];
      const inked = /\S/.test(it.str);
      const last = obs.runs[obs.runs.length - 1];
      const along = last ? (x - last.x) * last.dx + (y - last.y) * last.dy : 0;
      const across = last ? (y - last.y) * last.dx - (x - last.x) * last.dy : 0;
      // A space joins a run only as a word space does (three quarters of its size or less): Chrome
      // writes the gaps between separate labels as whitespace items too, 57 units wide (measured).
      // Half its size was the limit until group 9b: pdf.js gives the space between two inline
      // spans as an item 0.502 of the size wide (measured 2026-11-10), so the words either side
      // were glued into one ("BoldwordSlantword").
      const wordSpace = inked || (it.width ?? 0) <= 0.75 * size;
      if (
        last &&
        last.page === p &&
        wordSpace &&
        Math.abs(across) < 0.1 * size &&
        Math.abs(dx - last.dx) + Math.abs(dy - last.dy) < 0.01 &&
        along >= -0.1 * size &&
        along - last.width < 0.33 * size + (last.spaces ?? 0)
      ) {
        last.pieces = [
          ...(last.pieces ?? []),
          ...own.map((q) => ({ at: last.text.length + q.at, style: q.style })),
        ];
        last.text += it.str;
        for (const q of own) if (q.style) last.styles = [...(last.styles ?? []), q.style];
        if (inked) {
          last.width = along + (it.width ?? 0);
          last.spaces = 0;
        } else last.spaces = (last.spaces ?? 0) + (it.width ?? 0);
      } else if (inked) {
        obs.runs.push({
          page: p,
          text: it.str,
          x,
          y,
          width: it.width ?? 0,
          size,
          dx,
          dy,
          spaces: 0,
          styles: own.flatMap((q) => (q.style ? [q.style] : [])),
          pieces: own,
        });
      }
    }
    // Text too small to read is still in the text layer: 0.17 pt and a `scale(0.01)` passed
    // every word check (class B, re-check 2). The size is the item's smaller axis on the page.
    for (const raw of items) {
      const it = raw as { str?: string; transform?: number[] };
      if (typeof it.str !== "string" || !/\S/.test(it.str) || !Array.isArray(it.transform))
        continue;
      const [a, b, c, d] = it.transform;
      const size = Math.min(Math.hypot(a, b), Math.hypot(c, d));
      obs.smallestText = Math.min(obs.smallestText, size);
      if (size < MIN_TEXT_PT) obs.tinyTextPages.add(p);
    }

    obs.text += `${text}\n`;
    // For the core, the visual lines ride after the text ({@link VISUAL_LINES}); everything else
    // here reads the text alone.
    obs.pageTexts.push(`${text}${VISUAL_LINES}${visualLines(items)}`);
    if (text.trim().length === 0 && !drew) obs.blankPages.push(p);

    // These two patterns are specific to the SkyCiv diagram, which prints its
    // title at the top and its axis caption at the bottom -- landing on
    // different pages means the drawing was cut in half. A template that labels
    // its diagrams differently makes this check find nothing, so the count is
    // reported rather than assumed; zero means it did not run, not that
    // everything is fine.
    if (/Displacements\s*z-axis/i.test(text)) obs.diagramTitlePages.push(p);
    if (/Position\s*along\s*member/i.test(text)) obs.diagramAxisPages.push(p);
    // Paired in reading order, not by page: each title opens a diagram, its caption closes it,
    // and one still open at the page's end was cut. By page, two titles and one caption on a page
    // hid the second diagram's split (class B).
    for (const m of text.matchAll(/Displacements\s*z-axis|Position\s*along\s*member/gi)) {
      if (/^Displacements/i.test(m[0])) openDiagrams++;
      else if (openDiagrams > 0) openDiagrams--;
    }
    if (openDiagrams > 0) {
      obs.cutDiagramPages.push(p);
      openDiagrams = 0;
    }

    // Report headings are template-specific too, but this one fails loudly: no match means the
    // count will not equal the number of sources. The verification replaces these with the core's
    // report starts, which also finds a report that prints no member heading (2026-11-11).
    if (/MEMBER\s*#?\s*\d+\s*DESIGN\s*REPORT/i.test(text)) obs.headingPages.push(p);
    // Everything needed from the page is in `obs`: pdf.js's caches for it (its operator list,
    // fonts, text) go now, not at the end of the document (2026-11-11: ~40 % of what reading the
    // 36ft report kept, measured on a cut).
    page.cleanup();
  }

  return obs;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

// The baked document is written beside the PDF, under the PDF's name.
const outputHtml = `${outputPdf.replace(/\.pdf$/i, "")}.html`;

// Files this tool owns are never inputs. The browser example sits beside the
// reports; ingesting it as a report would inflate the build. Everything else in
// the folder is treated as a report, so keep other HTML out of it.
//
// The baked document is NOT excluded by name. It used to be, wherever the output
// was, so `reports out/member_3_report.pdf` silently dropped
// reports/member_3_report.html from the package -- and from both sides of the
// verification, so the build still passed. The scan is one level deep and
// filters to files, so an output folder inside the input one (CompiledPDF/) is
// never visible to it; only an output written INTO the input folder can collide,
// and that is handled below by content, not by name.
const TOOL_OWNED = new Set(["browser_example.html"]);

// A real path as a comparison key: one separator, no trailing one, one case.
// Case-folding everywhere is the conservative direction: on a case-sensitive
// filesystem it can only refuse a build, never let one overwrite a report.
const pathKey = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** A document this tool baked: its fixed title and its first report wrapper. */
const isBakedDocument = (html: string) =>
  html.includes("<title>Combined Design Report</title>") &&
  html.includes('<div class="report-sheet rs0">');

// Now that the defaults come from the working directory, "ran it from the wrong
// folder" is the ordinary mistake, and a raw ENOENT stack trace is a poor way to
// report it. Name the folder that is missing and how to point at another one.
// Initialised rather than left definite-assigned: the catch exits, but that
// relies on control-flow analysis seeing through a namespaced never-returning
// call, which is not worth depending on.
let allHtml: string[] = [];
const contents = new Map<string, string>();
/** The zip's bytes as read: the PDF is added to THESE, and only if the file still holds them. */
let zipBytes: Uint8Array = new Uint8Array(0);
/** The PDF an earlier run added to the zip (found by its mark), or null. */
let zipOwnPdf: string | null = null;
if (zipPath !== null) {
  try {
    zipBytes = await rt.readFile(zipPath);
    const read = await readZipReports(zipBytes, zipPdfName);
    zipOwnPdf = read.own;
    for (const r of read.reports) {
      allHtml.push(r.name);
      contents.set(r.name, r.html);
    }
  } catch (e) {
    const why = (e as Error).message;
    console.error(`Cannot compile this zip:\n  ${zipPath}\n`);
    console.error(why);
    // The layout hint only where the layout is the problem: a zip locked by another program (EBUSY)
    // or a report in another charset was told "a SkyCiv export is a flat set of reports".
    if (/more than a flat set of reports/.test(why)) {
      console.error(`\nA SkyCiv export is a flat set of member_*.html reports.`);
    }
    console.error("Nothing was changed.");
    rt.exit(1);
  }
} else {
  try {
    allHtml = (await rt.listFiles(htmlDir)).filter((n) => n.toLowerCase().endsWith(".html"));
  } catch {
    console.error(`No such folder:\n  ${htmlDir}\n`);
    if (positional[0]) {
      console.error("Check the path given as the first argument.");
      console.error("If it contains spaces, wrap the whole path in quotes.");
    } else {
      console.error(`Nothing to compile here. Either:`);
      console.error(`  - run this from the folder holding your member_*.html reports, or`);
      console.error(`  - run it from a folder containing ${INPUT_DIR}/, or`);
      console.error(`  - give the folder as an argument: s3d-reportcompiler "<path to reports>"`);
    }
    console.error(`\nRun with --help for examples.`);
    rt.exit(1);
  }

  // Every ".html" entry is accounted for: compiled, or reported as skipped below. One that is not a
  // readable file -- a folder named *.html, a broken link -- is refused here: it is a report the
  // package would otherwise lack without a word (a linked report was missing that way, with PASS).
  const unreadable = (await rt.listNames(htmlDir)).filter(
    (n) => n.toLowerCase().endsWith(".html") && !allHtml.includes(n),
  );
  if (unreadable.length > 0) {
    console.error(`Not a readable report file (a folder, or a broken link?):`);
    for (const n of unreadable) console.error(`  ${rt.joinPath(htmlDir, n)}`);
    console.error(`\nEvery .html in the input folder is a report. Fix or move these, then re-run.`);
    rt.exit(1);
  }
  // A report saved as `.htm` is still a report: left out, the package lacked it with PASS (12 of 13
  // compiled), where the zip path refuses it (2026-11-07 review 4).
  // `.shtml`, `.mhtml` / `.mht` (a browser's "save as single file") too: each was left out the same
  // way, with PASS (review 5).
  const htm = (await rt.listNames(htmlDir)).filter((n) =>
    /\.(?:htm|xhtml|shtml|mhtml|mht)$/i.test(n),
  );
  if (htm.length > 0) {
    console.error(`Not compiled, and not a report name this tool reads (.html):`);
    for (const n of htm) console.error(`  ${rt.joinPath(htmlDir, n)}`);
    console.error(
      `\nRename each report to .html, or move the file out of the folder, then re-run.`,
    );
    rt.exit(1);
  }

  // Read once, here: every input is needed below to tell reports from previous
  // bakes, and again to compile. As bytes, decoded by decodeReport -- as the zip's entries are: a
  // lenient UTF-8 read turned a Windows-1252 report's "²" into U+FFFD on BOTH sides of the
  // verification, and it passed (2026-11-07 review). Every unreadable one is named.
  const undecodable: string[] = [];
  for (const name of allHtml) {
    const file = rt.joinPath(htmlDir, name);
    if (TOOL_OWNED.has(name.toLowerCase())) {
      contents.set(name, await rt.readTextFile(file)); // skipped below, never compiled
      continue;
    }
    try {
      contents.set(name, decodeReport(await rt.readFile(file), name));
    } catch (e) {
      undecodable.push((e as Error).message);
    }
  }
  if (undecodable.length > 0) {
    console.error("Cannot read these reports as the text a browser shows:");
    for (const m of undecodable) console.error(`  ${m}`);
    console.error("\nNothing was changed. Re-save them as UTF-8 (SkyCiv's own exports are).");
    rt.exit(1);
  }
}

// A previous run's baked document is never an input, WHATEVER its name: a bake
// left in the folder by a run named a.pdf would otherwise be compiled into a run
// named b.pdf as one more "report" -- every report twice, and verification
// passes, because the copy is on both sides of it. Recognised by content.
const bakedLeftovers = new Set(allHtml.filter((n) => isBakedDocument(contents.get(n) ?? "")));

// An output must never land on a source report: the baked HTML would overwrite
// it (and --no-keep-html then delete it), and an output named *.html would be
// deleted as a "stale PDF" before Chrome writes over it. Compared by REAL path,
// not by spelling: a junction, symlink, subst drive or 8.3 name reaching the
// input folder another way still names the same file. An output path that does
// not exist yet cannot overwrite anything. Only a previous bake may be replaced,
// and only by the baked HTML.
// By file identity too (device + file number): a hard link names the same file under another
// path, which no real-path comparison can see (2026-11-06).
// A zip's reports are not files, so nothing on disk can be one of them (the zip itself is never
// written until the end, and then only by the rename of a checked copy).
const inputByRealPath = new Map<string, string>();
const inputByIdentity = new Map<string, string>();
for (const name of zipPath === null ? allHtml : []) {
  const path = rt.joinPath(htmlDir, name);
  inputByRealPath.set(pathKey(await rt.realPath(path)), name);
  const id = await rt.fileIdentity(path);
  if (id !== null) inputByIdentity.set(id, name);
}
for (const out of zipPath === null ? new Set([outputPdf, outputHtml]) : []) {
  let real: string;
  try {
    real = pathKey(await rt.realPath(out));
  } catch {
    continue; // nothing there yet
  }
  const id = await rt.fileIdentity(out);
  const name = inputByRealPath.get(real) ?? (id === null ? undefined : inputByIdentity.get(id));
  if (name === undefined) continue;
  if (out === outputHtml && out !== outputPdf && bakedLeftovers.has(name)) continue;
  console.error(`The output would overwrite a source report:\n  ${rt.joinPath(htmlDir, name)}\n`);
  console.error("Every .html in the input folder is a report. Choose an output name that is");
  console.error("not one of them, or write the output to another folder (the default is");
  console.error(`${OUTPUT_DIR}/ under the working directory).`);
  rt.exit(1);
}

// The baked HTML is written beside the PDF, under its name, and replaced -- or deleted, with
// --no-keep-html. A file of that name that is not a previous bake is the user's: `reports
// site/index.pdf` replaced site/index.html, and with --no-keep-html deleted it (2026-11-06 review;
// only the zip build checked). Both builds refuse now.
if ((await rt.fileExists(outputHtml)) && !isBakedDocument(await rt.readTextFile(outputHtml))) {
  console.error(`A file the build would overwrite is already there:\n  ${outputHtml}\n`);
  console.error(
    "It is not a document this tool baked. Move or rename it (or choose another output",
  );
  console.error("name), then re-run.");
  rt.exit(1);
}

const entries = sortReportNames(
  allHtml.filter((n) => !TOOL_OWNED.has(n.toLowerCase()) && !bakedLeftovers.has(n)),
);

if (entries.length === 0) {
  // Reaching here without positional[0] means the working directory had no
  // nested input folder AND no reports of its own. Someone who runs the command
  // in the wrong place gets the whole usage text, not a one-line rebuke -- this
  // is the most likely first experience of the tool going wrong.
  console.error(`No .html reports found in:\n  ${zipPath ?? htmlDir}\n`);
  if (zipPath !== null) {
    console.error(`The zip holds no .html reports. Nothing was changed.`);
  } else if (!positional[0]) {
    console.error(`Looked for a ${INPUT_DIR}/ folder here, then for *.html here.\n`);
    console.error(helpText());
  } else {
    console.error(`That folder exists but holds no .html files.`);
    console.error(`Run with --help for examples.`);
  }
  rt.exit(1);
}

// The output folder is part of the layout, not something the user has to
// pre-create -- and Chrome will not create a missing directory for
// --print-to-pdf, it just fails and still exits 0. Created under the working
// directory by default, and only once there is actually something to compile.
const outputDir = outputPdf.replace(/[\\/][^\\/]*$/, "");

const skipped = allHtml.length - entries.length;

/** How to point the build at a browser, said whenever one is needed and not found. */
function noChromeHelp(): void {
  console.error("One of them renders every report the native renderer does not draw (maths, a");
  console.error("drawing, or what it refuses), so it has to be installed. If you already have one");
  console.error("somewhere non-standard, point at the executable:\n");
  console.error(`  Windows   set CHROME_PATH=C:\\Path\\To\\chrome.exe`);
  console.error(
    `  macOS     export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`,
  );
  console.error(`  Linux     export CHROME_PATH=/usr/bin/chromium`);
}

// Found now, needed only if a report goes to Chrome: under S3D_RENDERER=chrome every report does,
// so its absence stops the build here, before the bake; otherwise once the reports are routed.
const chrome = await rt.findChrome();
if (!chrome && rendererMode === "chrome") {
  console.error("Could not find Google Chrome or Microsoft Edge.\n");
  noChromeHelp();
  rt.exit(1);
}

console.log(`Compiling ${entries.length} report(s) on ${rt.RUNTIME}`);
if (zipPath !== null) {
  console.log(
    `  zip:      ${rt.baseName(zipPath)}, ${allHtml.length} report entr${allHtml.length === 1 ? "y" : "ies"}` +
      (zipOwnPdf === null ? "" : `, and ${zipOwnPdf} from an earlier run (it will be replaced)`),
  );
}
if (skipped > 0) {
  console.log(`  skipped:  ${skipped} tool-owned .html file(s)`);
  for (const name of bakedLeftovers) console.log(`            ${name} (a previous bake)`);
  // Named too: a real report of that name would otherwise drop out under a count alone.
  for (const name of allHtml.filter((n) => TOOL_OWNED.has(n.toLowerCase()))) {
    console.log(`            ${name} (the browser example, skipped by name)`);
  }
}

const sources: string[] = [];
const bodies: string[] = [];
const styles: string[] = [];

const unbakeable: string[] = [];
for (let i = 0; i < entries.length; i++) {
  const src = contents.get(entries[i]) ?? "";
  sources.push(src);

  // Every report carries its own stylesheet, scoped to its own wrapper, and its
  // own id namespace, so reports that disagree about CSS or ids cannot
  // interfere with one another.
  styles.push(bakeStyle(src, `.rs${i}`, `r${i}-`));
  // A report whose maths delimiters cannot be read is refused by name, every one of them, as an
  // unreadable file is (a config only running it could tell; roadmap task 18 item 1).
  try {
    bodies.push(bakeBody(src, `r${i}-`));
  } catch (e) {
    if (!/^cannot read its maths delimiters/.test((e as Error).message)) throw e;
    unbakeable.push(`${entries[i]}: ${(e as Error).message}`);
  }
}
if (unbakeable.length > 0) {
  console.error("Cannot tell which maths delimiters these reports use:");
  for (const m of unbakeable) console.error(`  ${m}`);
  console.error(
    "\nNothing was written. Give the report a literal tex2jax config (SkyCiv's own exports have one).",
  );
  rt.exit(1);
}

// Linked images (owner, 2026-11-09: "a linked image must fetch the image for inclusion into the
// pdf for fidelity of the documents"). The document loads nothing from outside, so an image a
// report links to would print BLANK -- and, uncounted by the verification (it counts embedded
// images), vanish unnoticed. Each is fetched as a browser opening the report would find it --
// resolved against the report's own file URL; http(s) from the web -- typed by its bytes, and
// embedded in the body AND the source, so the verification checks each against what was fetched.
// One that cannot be had stops the build, by name.
{
  const fetched = new Map<string, string>(); // absolute URL -> data: URI
  const failures: string[] = [];
  let fromWeb = 0;
  let embedded = 0;
  for (let i = 0; i < bodies.length; i++) {
    const links = linkedImages(bodies[i]);
    if (links.length === 0) continue;
    const found = new Map<string, string>();
    const base = zipPath === null ? await rt.toFileUrl(rt.joinPath(htmlDir, entries[i])) : null;
    for (const link of links) {
      let url: URL;
      try {
        // in a zip a report has no folder: only an absolute link resolves
        url = base === null ? new URL(link) : new URL(link, base);
      } catch {
        failures.push(
          `${entries[i]}: "${link}" -- ${base === null ? "a zip holds reports only; a relative link has no file to name" : "not a link a browser can follow"}`,
        );
        continue;
      }
      url.hash = "";
      const key = url.href;
      if (!fetched.has(key)) {
        let bytes: Uint8Array;
        try {
          if (url.protocol === "file:") {
            bytes = await rt.readFile(await rt.fromFileUrl(key));
          } else if (url.protocol === "http:" || url.protocol === "https:") {
            const res = await fetch(key, { signal: AbortSignal.timeout(LINK_FETCH_TIMEOUT_MS) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            bytes = new Uint8Array(await res.arrayBuffer());
            fromWeb++;
          } else {
            throw new Error(`a ${url.protocol} link, which this tool does not fetch`);
          }
        } catch (e) {
          const why =
            (e as Error).name === "TimeoutError"
              ? `did not download within ${LINK_FETCH_TIMEOUT_MS / 1000} s`
              : (e as Error).message;
          failures.push(`${entries[i]}: "${link}" -- ${why}`);
          continue;
        }
        const type = sniffImageType(bytes);
        if (type === null) {
          failures.push(`${entries[i]}: "${link}" -- not an image (${bytes.length} bytes)`);
          continue;
        }
        let binary = "";
        for (const b of bytes) binary += String.fromCharCode(b);
        fetched.set(key, `data:${type};base64,${btoa(binary)}`);
      }
      const uri = fetched.get(key);
      if (uri !== undefined) found.set(link, uri);
    }
    bodies[i] = inlineLinkedImages(bodies[i], found);
    sources[i] = inlineLinkedImages(sources[i], found);
    embedded += found.size;
  }
  // Each one embedded, or the build stops: none may print blank.
  for (let i = 0; i < bodies.length && failures.length === 0; i++) {
    for (const link of linkedImages(bodies[i]))
      failures.push(`${entries[i]}: "${link}" -- not embedded`);
  }
  if (embedded > 0) {
    console.log(
      `  links:    ${embedded} linked image(s) embedded` +
        (fromWeb > 0 ? ` (${fromWeb} from the web)` : ""),
    );
  }
  if (failures.length > 0) {
    console.error("");
    console.error("ERROR: a linked image could not be embedded.");
    for (const f of failures.slice(0, 20)) console.error(`  ${f}`);
    if (failures.length > 20) console.error(`  ...and ${failures.length - 20} more`);
    console.error("");
    console.error("It would print blank. Put the image where the link points (beside the report,");
    console.error("for a relative link), or embed it in the report, then re-run.");
    await noteEarlierPdf();
    rt.exit(1);
  }
}

console.log(`  delims:   ${[...delimSignatures][0] ?? "none"}`);
if (delimSignatures.size > 1) {
  console.warn(`  warning: reports declare ${delimSignatures.size} different delimiter sets`);
}
for (const skipped of skippedDelims) {
  console.warn(
    `  warning: refused degenerate delimiter "${skipped}" -- it would match ordinary prose`,
  );
}
for (const selector of svgStyleWarnings) {
  console.warn(
    `  warning: SVG rule "${selector}" could not be hoisted; its <style> block was moved to ` +
      `its report's stylesheet (in HTML it applies to the whole page)`,
  );
}

console.log(`  math:     ${mathStats.converted} expressions, ${mathStats.failed} failed`);
if (mathStats.failed > 0) console.warn(`  first failure: ${mathStats.firstFailure}`);

// Every removal and rewrite is reported. For a certified calculation package,
// "nothing was lost" has to be auditable rather than assumed.
console.log(
  `  audit:    ${audit.loadersRemoved} loader(s) removed, ` +
    `${audit.visibilityNeutralised} visibility gate(s) opened, ` +
    `${audit.heightNeutralised} height:100% relaxed, ` +
    `${audit.atPageDropped} @page rule(s) superseded, ` +
    `${audit.strayTokensDropped} stray CSS token(s) cleaned`,
);
if (audit.bodyTagMissing > 0) {
  console.warn(`  warning: ${audit.bodyTagMissing} report(s) had no <body>; whole file used`);
}
// The rest of what the bake removes or moves -- printed only when it removed something, so an
// ordinary build's output is unchanged.
const removed = [
  [bakeRemovals.activeAttributes, "event handler(s) / javascript: URL(s)"],
  [bakeRemovals.metaBaseTags, "<meta>/<base> tag(s) in a body"],
  [bakeRemovals.blocklessAtRules, "@import/@charset/@namespace rule(s)"],
  [bakeRemovals.atRules, "CSS at-rule(s) that cannot be scoped"],
  [bakeRemovals.bodySheetsMoved, "body <style> block(s) moved into the scoped sheet"],
  [bakeRemovals.noscript, "<noscript> element(s), which a browser does not draw"],
  [bakeContainment.strayDivEnds, "stray </div>(s) that would have closed a report's wrapper"],
  [bakeContainment.closedAtEnd, "element(s) a report left open, closed at its end"],
] as const;
if (removed.some(([n]) => n > 0)) {
  console.log(
    `  removed:  ${removed
      .filter(([n]) => n > 0)
      .map(([n, what]) => `${n} ${what}`)
      .join(", ")}`,
  );
}
for (const rule of cssWarnings) {
  console.warn(`  warning: CSS "${rule}" cannot be scoped to its report; it was left out`);
}
for (const warning of bakeWarnings) console.warn(`  warning: ${warning}`);

/**
 * Said with a refusal before the render: a PDF already at the output name is an EARLIER build's.
 * It is left (a refusal deletes nothing), but it does not reflect these reports, and a reader
 * finding it beside a failed run could take it for this one (2026-11-06 review).
 */
async function noteEarlierPdf(): Promise<void> {
  const earlier = zipPath === null ? outputPdf : zipKeptPdf;
  if (await rt.fileExists(earlier)) {
    console.error(
      `\nThe PDF already at\n  ${earlier}\nis from an earlier build. It was not replaced,`,
    );
    console.error("and it does NOT reflect the reports as they are now.");
  }
}

const leftovers = findLeftoverMath(bodies.join(""));
if (leftovers.length > 0 || mathStats.failed > 0) {
  console.error("");
  console.error("ERROR: unrendered mathematics reached the baked document.");
  if (mathStats.failed > 0) console.error(`  ${mathStats.failed} expression(s) failed to typeset`);
  for (const l of leftovers) console.error(`  ${l}`);
  console.error("");
  console.error("These are sealed engineering calculations; refusing to emit a PDF");
  console.error("containing raw LaTeX. Check the reports' tex2jax configuration.");
  await noteEarlierPdf();
  rt.exit(1);
}

// Cached in the working directory, not inside the input folder: that folder
// should contain reports and nothing else.
let mathCss = "";
try {
  mathCss = await inlineFonts(
    mathStyleSheet(),
    rt.joinPath(workingDir || htmlDir, ".mathjax-fonts"),
  );
} catch (e) {
  console.error(`\nERROR: the maths fonts could not be loaded.\n  ${(e as Error).message}\n`);
  console.error("The first build downloads them once into .mathjax-fonts/ in this folder; later");
  console.error("builds work offline. Check the network (or a login page on it) and that this");
  console.error("folder is writable, then re-run.");
  await noteEarlierPdf();
  rt.exit(1);
}

const combinedHtml = assembleDocument(bodies, styles, mathCss);

// The reference guard (findBrokenReferences, in the core since 2026-11-06 so the browser path runs
// it too): a reference that resolved in its own source must still resolve in its bake, or a
// gradient, clip or arrowhead silently vanishes -- and the PDF checks below cannot see that.
{
  const check = findBrokenReferences(
    sources.map((source, i) => ({ source, style: styles[i], body: bodies[i], prefix: `r${i}-` })),
  );
  const broken = check.broken.map((b) => `${entries[b.report]}: #${b.target}`);
  console.log(
    `  refs:     ${check.references} id reference(s), ${check.unresolved} unresolved, ` +
      `${broken.length} broken by the bake`,
  );
  if (broken.length > 0) {
    console.error("");
    console.error("ERROR: the bake broke id references that resolved in the sources.");
    console.error(`  broken: ${broken.slice(0, 10).join(", ")}`);
    console.error("");
    console.error("A graphic's gradient, clip path or marker would silently vanish; refusing");
    console.error("to emit a PDF. Every renamed id must carry its references with it.");
    await noteEarlierPdf();
    rt.exit(1);
  }
}

// Every way of writing a reference to another host: an attribute quoted either way or bare,
// `srcset`, `url(…)` in a sheet or a style, `//host/…` as much as `https://…`. It used to count
// double-quoted `href="http…"` / `src="http…"` only (1 of 7 spellings). The document's CSP blocks
// the loads themselves; this says how many the bake left.
const externalRefs =
  (
    combinedHtml.match(
      /(?<![\w:-])(?:src|href|srcset|poster|data|action|formaction|xlink:href)\s*=\s*["']?\s*(?:https?:)?\/\//gi,
    ) ?? []
  ).length + (combinedHtml.match(/url\(\s*["']?\s*(?:https?:)?\/\//gi) ?? []).length;
// Event-handler attributes are scripts too; the bake removes them, so any left is a bake bug.
const scripts =
  (combinedHtml.match(/<script/gi) ?? []).length +
  (combinedHtml.match(/<[a-zA-Z](?:"[^"]*"|'[^']*'|[^"'<>])*>/g) ?? []).filter((tag) =>
    // Quoted values removed first, so "on…=" inside one is text; read whole, so a ">" inside an
    // earlier value does not hide a handler after it.
    /\son[a-z]+\s*=/i.test(tag.replace(/"[^"]*"|'[^']*'/g, '""')),
  ).length;
if (externalRefs > 0 || scripts > 0) {
  console.warn(
    `  warning: baked HTML still has ${scripts} script(s) and ${externalRefs} external ref(s)`,
  );
}

// ---------------------------------------------------------------------------
// Which renderer draws each report (roadmap task 19, target 1; owner 2026-11-12). Decided before
// anything on disk is touched, so a refusal here deletes nothing.
// ---------------------------------------------------------------------------

/**
 * Why a report goes straight to Chrome under `auto`: what the native renderer cannot draw yet
 * (maths, inline drawings), so trying it would only cost time. `<svg` is looked for anywhere in the
 * body, an attribute's value included: a report sent to Chrome that need not be is drawn as before.
 */
function needsChrome(body: string): string | null {
  if (/<mjx-/i.test(body)) return "with maths";
  if (/<svg[\s/>]/i.test(body)) return "with a drawing";
  return null;
}

/** Each report's renderer, why, and -- drawn natively -- its PDF. */
const routes: { renderer: "chrome" | "native"; why: string; pdf: Uint8Array | null }[] = [];
{
  const nativeRefusals: string[] = [];
  let fonts: Awaited<ReturnType<typeof rt.readRenderFonts>> | null = null;
  for (let i = 0; i < bodies.length; i++) {
    const why =
      rendererMode === "chrome"
        ? "S3D_RENDERER=chrome"
        : rendererMode === "auto"
          ? needsChrome(bodies[i])
          : null;
    if (why !== null) {
      routes.push({ renderer: "chrome", why, pdf: null });
      continue;
    }
    if (fonts === null) {
      try {
        fonts = await rt.readRenderFonts();
      } catch (e) {
        // A missing or altered font file: said as a message, not a stack trace (T1-2: an
        // installed package with one font byte changed crashed here).
        console.error(
          `\nERROR: the native renderer's fonts could not be read.\n  ${(e as Error).message}\n`,
        );
        console.error(
          "They ship with the package (fonts/liberation/) and are checked against their",
        );
        console.error(
          "recorded hashes. Reinstall the package; from a clone, restore fonts/ from git.",
        );
        console.error("S3D_RENDERER=chrome draws every report with Chrome instead.");
        await noteEarlierPdf();
        rt.exit(1);
      }
    }
    const t0 = Date.now();
    // On its own, under its own index: its stylesheet was scoped to `.rs{i}` when it was baked.
    const out = await renderDocument(
      assembleReports([bodies[i]], [styles[i]], mathCss, [i]),
      fonts,
    );
    collectGarbage(); // the layout's working memory, before the next report
    if (out.pdf !== null) {
      routes.push({ renderer: "native", why: "", pdf: out.pdf });
      console.log(
        `  native:   ${out.pages} pages laid out in ${((Date.now() - t0) / 1000).toFixed(1)} s, no browser` +
          (out.scale < 1 ? ` (shrunk to fit: ${(out.scale * 100).toFixed(1)}%)` : "") +
          ` -- ${entries[i]}`,
      );
      continue;
    }
    const named = `${out.refused.slice(0, 3).join("; ")}${out.refused.length > 3 ? `; and ${out.refused.length - 3} more` : ""}`;
    if (rendererMode === "native") {
      nativeRefusals.push(entries[i], ...out.refused.map((r) => `  - ${r}`));
      continue;
    }
    routes.push({ renderer: "chrome", why: "refused by the native renderer", pdf: null });
    console.log(`  chrome:   ${entries[i]} -- the native renderer cannot draw it: ${named}`);
  }
  if (nativeRefusals.length > 0) {
    console.error("");
    console.error("ERROR: the native renderer refused (S3D_RENDERER=native):");
    for (const line of nativeRefusals) console.error(`  ${line}`);
    console.error("");
    console.error("It draws a subset of HTML and CSS and stops rather than approximate. Leave");
    console.error("S3D_RENDERER unset to send such a report to Chrome.");
    await noteEarlierPdf();
    rt.exit(1);
  }
}

/** Consecutive reports with the same renderer: a Chrome part is ONE document, as before. */
const parts: { renderer: "chrome" | "native"; reports: number[]; pdf: Uint8Array | null }[] = [];
for (const [i, route] of routes.entries()) {
  const last = parts.at(-1);
  if (route.renderer === "chrome" && last?.renderer === "chrome") last.reports.push(i);
  else parts.push({ renderer: route.renderer, reports: [i], pdf: route.pdf });
}
for (const part of parts) {
  if (part.renderer !== "chrome") continue;
  const whys = new Map<string, number>();
  for (const i of part.reports) whys.set(routes[i].why, (whys.get(routes[i].why) ?? 0) + 1);
  const first = entries[part.reports[0]];
  const last = entries[part.reports.at(-1) as number];
  console.log(
    `  chrome:   ${part.reports.length} report(s), ${first}${part.reports.length > 1 ? ` … ${last}` : ""}` +
      ` -- ${[...whys].map(([why, n]) => `${n} ${why}`).join(", ")}`,
  );
}
if (parts.length > 1) {
  console.log(`  parts:    ${parts.length}, joined in report order into one PDF`);
}
if (!chrome && parts.some((p) => p.renderer === "chrome")) {
  const need = parts.filter((p) => p.renderer === "chrome").flatMap((p) => p.reports);
  console.error("");
  console.error(
    `ERROR: ${need.length} report(s) need Chrome, and neither Chrome nor Edge was found:`,
  );
  for (const i of need.slice(0, 10)) console.error(`  ${entries[i]} (${routes[i].why})`);
  if (need.length > 10) console.error(`  ...and ${need.length - 10} more`);
  console.error("");
  noChromeHelp();
  await noteEarlierPdf();
  rt.exit(1);
}

/**
 * Root (uid 0) on a POSIX host: the one case Chrome needs `--no-sandbox` to start.
 * Platform: linux-x64, linux-arm64, mac-x64, mac-arm64 (cmem/platforms.md).
 */
const runningAsRoot =
  typeof process !== "undefined" && typeof process.getuid === "function" && process.getuid() === 0;

/**
 * Whether Chrome's sandbox is turned off: as root (it cannot start with one there), or when
 * `S3D_CHROME_NO_SANDBOX=1` asks -- for a host where Chrome finds no usable sandbox as an ordinary
 * user (Ubuntu 24.04 restricts the user namespaces it needs). Off by default, and said when on.
 */
const noSandbox = runningAsRoot || sandboxOptOut;
if (noSandbox) {
  console.log(`  sandbox:  OFF (${runningAsRoot ? "running as root" : "S3D_CHROME_NO_SANDBOX"})`);
}

// Chrome prints to an UNVERIFIED name; only a passed verification (or an explicit --no-verify)
// gives the file its final one. A failed or crashed run used to leave a finished-looking PDF
// under the final name, "Created …" already printed (2026-11-06).
const candidatePdf = `${outputPdf.replace(/\.pdf$/i, "")}.unverified.pdf`;

// Chrome exits 0 even when printing fails, so "no file" is the only reliable
// failure signal -- but only if there is no file to begin with. A leftover PDF
// from an earlier run would otherwise be read back and reported as this run's
// output, turning a failed build into a silently stale one. So the old PDF must
// be GONE, not merely asked to go: removeQuietly swallows a failed delete, and a
// PDF open in a viewer on Windows cannot be deleted or written -- but can be read.
// Platform: win-x64, win-arm64 (cmem/platforms.md).
// From a zip the PDF never takes its final name on disk -- it goes into the zip -- so a file of
// that name beside the zip is the user's, and is left alone. But `<zip>.verified.pdf` is this
// tool's, from an earlier run whose zip update failed, and goes now, as the folder build's old PDF
// does: removed afterwards with removeQuietly, one held open in a viewer survived a later
// SUCCESSFUL build beside the new zip, still called "verified", without a word -- and a failed
// build left it unmentioned (2026-11-07 review).
for (const old of zipPath === null ? [outputPdf, candidatePdf] : [candidatePdf, zipKeptPdf]) {
  const existed = await rt.fileExists(old);
  await rt.removeQuietly(old);
  if (await rt.fileExists(old)) {
    console.error(`Could not remove the previous PDF:\n  ${old}\n`);
    console.error("It is probably open in a PDF viewer. Close it and run again.");
    // Said of what this file IS (review 4): Chrome never writes the zip's kept PDF, so "Chrome
    // could not write the new one" was wrong for it.
    console.error(
      old === zipKeptPdf
        ? "(An earlier build kept it beside the zip when its zip update failed; left in place, it\n" +
            "would still be called verified beside a zip that this build changes.)"
        : "(Left in place, Chrome could not write the new one, and the old one would be\n" +
            "read back as this run's output.)",
    );
    rt.exit(1);
  }
  // Removed with a word: it was an earlier build's verified PDF, and it is gone now.
  if (existed && old === zipKeptPdf) {
    console.log(
      `  removed:  ${zipKeptPdf}\n            (an earlier build's PDF, kept when its zip update failed)`,
    );
  }
}

// Created only now that there is something to write: a build refused earlier used to leave an
// empty output folder behind.
if (outputDir && outputDir !== outputPdf) {
  try {
    await rt.mkdirp(outputDir);
  } catch (e) {
    // A message, not a stack trace (review 4): a read-only drive, a file where a folder must go.
    console.error(`Cannot create the output folder:\n  ${outputDir}\n  ${(e as Error).message}\n`);
    console.error("Give an output path in a folder that can be written, then re-run.");
    rt.exit(1);
  }
}

// Only the Chrome profile needs to be temporary now. The baked document is a
// build artifact in its own right and belongs beside the PDF it produced.
const workDir = await rt.makeTempDir("compiled_reports_");
/** The updated zip while it is being written and checked, beside the original. */
let zipPartial: string | null = null;

// Ctrl-C (or a kill) during the build: Chrome is stopped too -- a SIGTERM sent to this process
// alone left it running, still able to write its PDF afterwards -- and the temp profile, the
// partial zip and the unverified PDF are removed (66 old profiles had collected in the temp
// folder). Always exit 130: the build used to carry on while cleanup ran, and end with 1 or 130
// depending on which finished first (2026-11-06 review).
const interrupt = new AbortController();
/**
 * From the first final rename on ({@link finalRename}), an interrupt is HELD: the build finishes
 * and then exits 130, naming what was given its final name ({@link finalNames}). The hold covered
 * the rename call alone, so an interrupt during the cleanup after it said "nothing was finished"
 * of a PDF already named, and one during a rename that then FAILED said "this is complete" and
 * deleted the verified PDF (2026-11-07 review 5).
 */
let finalStage = false;
/** The signal held during the final stage, acted on when the build ends. */
let heldSignal: string | null = null;
/** Each path a final rename gave its name to, in order. */
const finalNames: string[] = [];
/** Chrome's run while it lasts: an interrupt waits for it to stop before cleaning up. */
let rendering: Promise<unknown> | null = null;
// Removed SYNCHRONOUSLY on an interrupt, then exit: an asynchronous cleanup let the build go on
// beside it -- reading back, repacking and rewriting the unverified PDF it had just removed, or
// writing a partial zip it had not been told of (review 5).
const { rmSync } = await import("node:fs");
const removeNow = (path: string, recursive = false) => {
  try {
    rmSync(path, { recursive, force: true, maxRetries: 3 });
  } catch {
    // best effort, as removeQuietly
  }
};
if (typeof process !== "undefined" && typeof process.once === "function") {
  // SIGHUP (the terminal closed, a dropped SSH session) and SIGQUIT too, on POSIX: Chrome runs in
  // a process group of its own there, so a hang-up of the build's group no longer reaches it, and
  // it wrote its PDF after the build had died (review 5). Windows has neither signal.
  // Platform: win-x64, win-arm64 vs mac-*, linux-* (cmem/platforms.md).
  const signals =
    process.platform === "win32"
      ? (["SIGINT", "SIGTERM"] as const)
      : (["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const);
  for (const signal of signals) {
    process.once(signal, () => {
      interrupt.abort(); // stops Chrome, if it runs
      if (finalStage) {
        if (heldSignal === null) {
          heldSignal = signal;
          console.error(`\nInterrupted (${signal}): finishing the last step first...`);
        }
        return;
      }
      const cleanUp = () => {
        console.error(
          `\nInterrupted (${signal}): nothing was given its final name. Cleaning up...`,
        );
        removeNow(workDir, true);
        if (zipPartial !== null) removeNow(zipPartial);
        removeNow(candidatePdf);
        rt.exit(130);
      };
      // While Chrome runs, wait for it to stop (it was just told to), so it cannot write the PDF
      // after the cleanup; bounded, in case it will not die.
      if (rendering === null) cleanUp();
      else
        void Promise.race([rendering, new Promise((d) => setTimeout(d, 10_000))]).finally(cleanUp);
    });
  }
}

/**
 * Stop here, for good, once interrupted: the signal handler cleans up and exits 130. Called before
 * each step that gives something its final name -- an interrupt after Chrome finished (during the
 * verification or the zip write) used to let the build rename the PDF or replace the zip while the
 * cleanup ran, and then say "nothing was finished" (2026-11-07 review).
 */
async function haltIfInterrupted(): Promise<void> {
  if (interrupt.signal.aborted) await new Promise(() => {});
}

/**
 * `rt.rename(from, to)`, a step that gives something its final name: from here on an interrupt is
 * held to the end of the build ({@link finalStage}), and `to` is recorded once the rename is DONE.
 */
async function finalRename(from: string, to: string): Promise<void> {
  await haltIfInterrupted();
  finalStage = true;
  await rt.rename(from, to);
  finalNames.push(to);
}

// Set inside the try and acted on after the finally: rt.exit() is process.exit(),
// which skips finally blocks, so exiting in place left the temp Chrome profile
// behind on every failed verification.
let verificationFailed = false;
let zipFailed = false;
let buildFailed = false;

/**
 * Add the verified PDF to the zip, or say why not and leave the zip exactly as it was. The zip is
 * updated only if it still holds the bytes the reports were read from; the new one is written
 * beside it, read back and checked against the original by the core's independent check
 * ({@link checkZipUpdate}), and only then renamed over it -- one step, so there is never a
 * half-written zip under the real name. Returns false if the zip was not updated; the verified PDF
 * is then kept beside the zip.
 */
async function addPdfToZip(zip: string, pdfPath: string, htmlPath: string): Promise<boolean> {
  const pdfBytes = await rt.readFile(pdfPath);
  const same = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length && a.every((x, i) => x === b[i]);
  let problem = "";
  /** Past the rename the zip IS the new one: a later failure must not say "unchanged". */
  let replaced = false;
  try {
    if (!same(await rt.readFile(zip), zipBytes)) {
      problem = "the zip changed while the build ran (re-run on the zip as it is now)";
    } else {
      zipPartial = `${zip}.partial`;
      await rt.writeFile(zipPartial, zipWithFile(zipBytes, zipPdfName, pdfBytes, new Date()));
      const written = await rt.readFile(zipPartial);
      const failures = await checkZipUpdate(zipBytes, written, zipPdfName, pdfBytes);
      if (failures.length > 0) {
        problem = `the updated zip failed its check:\n${failures.map((f) => `    - ${f}`).join("\n")}`;
      } else {
        try {
          await finalRename(zipPartial, zip);
          zipPartial = null;
          replaced = true;
        } catch (e) {
          problem = `the zip could not be replaced -- is it open in another program? (${(e as Error).message})`;
        }
        if (replaced && !same(await rt.readFile(zip), written)) {
          problem = "the zip on disk is not the one that was checked";
        }
      }
    }
  } catch (e) {
    problem = (e as Error).message;
  }
  if (problem) {
    if (zipPartial !== null) await rt.removeQuietly(zipPartial);
    zipPartial = null;
    // The PDF passed: kept under ONE fixed name (an earlier one was removed before the render),
    // never under the zip's own name, where a stale copy outlived later builds.
    await finalRename(pdfPath, zipKeptPdf);
    console.error("");
    if (replaced) {
      console.error(
        `The PDF PASSED and the zip WAS replaced, but reading it back failed: ${problem}`,
      );
      console.error("Check the zip before issuing it, or re-run the build on it.");
    } else {
      console.error(`The PDF PASSED, but it was NOT added to the zip: ${problem}`);
      console.error("The zip is unchanged.");
    }
    console.error(`The verified PDF is kept at:\n  ${zipKeptPdf}`);
    return false;
  }
  await rt.removeQuietly(pdfPath);
  if (!keepHtml) await rt.removeQuietly(htmlPath);
  console.log(
    `\nAdded ${zipPdfName} to ${zip}` +
      (zipOwnPdf === null ? "" : ` (replacing ${zipOwnPdf}, from an earlier run)`),
  );
  console.log(`  checked:  every report entry unchanged, the PDF entry byte-identical`);
  if (keepHtml) console.log(`Kept ${htmlPath}`);
  return true;
}

try {
  // Both outputs live in the output directory: the baked HTML holds every
  // report exactly as rendered -- Chrome is given it whole when it draws every
  // report; in a mixed build each part is assembled from these same bakes
  // (assembleReports), in the temporary folder -- so keeping it next to the PDF
  // is what makes a result reproducible and inspectable after the fact.
  const htmlPath = outputHtml;

  // Encode once: String.length counts UTF-16 code units, not bytes, so
  // reporting it as a size would understate anything non-ASCII.
  const htmlBytes = new TextEncoder().encode(combinedHtml);
  await rt.writeFile(htmlPath, htmlBytes);
  console.log(`  html:     ${(htmlBytes.length / 1e6).toFixed(2)} MB, self-contained`);

  /** One document printed by Chrome to `pdfOut`, and its bytes; every failure thrown, named. */
  const printWithChrome = async (html: string, pdfOut: string): Promise<Uint8Array> => {
    const htmlUrl = await rt.toFileUrl(html);
    rendering = rt.runWithTimeout(
      chrome as string,
      [
        "--headless=new",
        "--disable-gpu",
        // No script runs in the render: the bake strips scripts and handlers, and the document itself
        // forbids scripting (its Content-Security-Policy, assembleDocument). Not by a Chrome flag:
        // `--blink-settings=scriptEnabled=false` makes --print-to-pdf write NO file (measured
        // 2026-11-06, Chrome; exit 0, empty stderr).
        // Chrome's sandbox stays on, except as root (a container), where Chrome cannot start with it.
        // It used to be off everywhere, justified as "the input is a document this script generated
        // itself" -- but the bake is made from whatever reports are in the folder (2026-11-06).
        ...(noSandbox ? ["--no-sandbox"] : []),
        // One language whatever the host's (task 18 8j): SVG's `systemLanguage` and `<switch>` draw
        // by it, so a host in another locale drew a different report; the verification reads by the
        // same "en-US" (measured: en, en-US, en-GB and "de, en" drawn; fr and "" not).
        "--lang=en-US",
        "--no-first-run",
        "--disable-extensions",
        // Chrome refuses to start against a profile already in use.
        `--user-data-dir=${rt.joinPath(workDir, "profile")}`,
        `--virtual-time-budget=${VIRTUAL_TIME_BUDGET_MS}`,
        "--run-all-compositor-stages-before-draw",
        "--no-pdf-header-footer",
        `--print-to-pdf=${pdfOut}`,
        htmlUrl,
      ],
      chromeTimeoutMs,
      interrupt.signal,
    );
    const result = (await rendering) as Awaited<ReturnType<typeof rt.runWithTimeout>>;
    rendering = null;
    // An interrupt is handled by its signal handler (cleanup, then exit 130); this flow stops here.
    await haltIfInterrupted();
    if (result.timedOut) {
      const limit =
        chromeTimeoutMs < 1000
          ? `${chromeTimeoutMs} ms`
          : `${Math.round(chromeTimeoutMs / 1000)} s`;
      throw new Error(
        `Chrome did not finish within ${limit} and was stopped. ` +
          `A larger document may need more: set S3D_CHROME_TIMEOUT_MS (milliseconds).`,
      );
    }
    let printed: Uint8Array;
    try {
      printed = await rt.readFile(pdfOut);
    } catch {
      // Said in plain words when the cause is the sandbox: its own message is easy to miss.
      const sandboxHint = /no usable sandbox|sandbox/i.test(result.stderr)
        ? "\nChrome could not start its sandbox here. If this host cannot provide one to an " +
          "ordinary user, set S3D_CHROME_NO_SANDBOX=1 for this build (the reports' own code is " +
          "still blocked: the bake strips it and the document forbids scripts)."
        : "";
      // Exit 0 and no file: the usual sign of a CHROME_PATH that names a launcher, which starts the
      // browser and exits before it has printed (review 4).
      const launcherHint =
        result.code === 0 && rt.env("CHROME_PATH")
          ? "\nCHROME_PATH must name the browser program itself, not a script that starts it and exits."
          : "";
      throw new Error(
        `Chrome produced no PDF (exit status ${result.code}).\n${result.stderr.trim()}${sandboxHint}${launcherHint}`,
      );
    }
    // Chrome's exit status counts too, even with a PDF written: it was never read, so a Chrome that
    // crashed after writing one still ended in "Created" under --no-verify (2026-11-06 review).
    if (result.code !== 0) {
      throw new Error(
        `Chrome wrote a PDF but exited with status ${result.code}, so the PDF cannot be trusted.\n` +
          result.stderr.trim(),
      );
    }
    return printed;
  };

  // The old PDF was removed, and proved gone, before the bake was written. Each Chrome part is
  // printed now (the native ones were drawn when the reports were routed). A Chrome part holding
  // every report prints the kept document itself, exactly as before routing existed; any other is
  // its own document in the temporary folder, its reports under their own indices.
  for (const [k, part] of parts.entries()) {
    if (part.renderer !== "chrome") continue;
    if (parts.length === 1) {
      part.pdf = await printWithChrome(htmlPath, candidatePdf);
      continue;
    }
    const partHtml = rt.joinPath(workDir, `part-${k + 1}.html`);
    await rt.writeFile(
      partHtml,
      new TextEncoder().encode(
        assembleReports(
          part.reports.map((i) => bodies[i]),
          part.reports.map((i) => styles[i]),
          mathCss,
          part.reports,
        ),
      ),
    );
    part.pdf = await printWithChrome(partHtml, rt.joinPath(workDir, `part-${k + 1}.pdf`));
  }
  // One part keeps its bytes as rendered (a native-only build stays byte-reproducible); several
  // are joined in report order.
  let rendered: Uint8Array;
  if (parts.length === 1) rendered = parts[0].pdf as Uint8Array;
  else {
    const joined = await joinParts(parts.map((p) => p.pdf as Uint8Array));
    rendered = joined.bytes;
    for (const name of joined.deadLinks) {
      console.warn(`  warning: a link to #${name} goes nowhere (its target is not printed)`);
    }
  }
  if (parts.length > 1 || parts[0].renderer === "native") {
    await rt.writeFile(candidatePdf, rendered);
  }

  console.log(`  rendered: ${(rendered.length / 1e6).toFixed(2)} MB`);
  collectGarbage(); // the render's working memory, before the packing and the verification

  // Parse once. The page count is available from the same document we repack,
  // so re-loading the saved bytes just to count pages would parse it twice.
  const pdf = await PDFDocument.load(rendered, { updateMetadata: false });
  const pageCount = pdf.getPageCount();

  let final = rendered;
  if (optimize) {
    const untagged = dropStructureTree(pdf);
    if (untagged > 0) console.log(`  untagged: ${untagged} structure-tree object(s) dropped`);
    const jpegs = recodeJpegs(pdf);
    if (jpegs.count > 0) {
      console.log(
        `  jpeg:     ${jpegs.count} image(s) re-coded losslessly, ` +
          `${(jpegs.before / 1e3).toFixed(0)} → ${(jpegs.after / 1e3).toFixed(0)} kB`,
      );
    }
    final = await pdf.save({ useObjectStreams: true });
    await rt.writeFile(candidatePdf, final);
    console.log(
      `  packed:   ${(final.length / 1e6).toFixed(2)} MB ` +
        `(${((1 - final.length / rendered.length) * 100).toFixed(0)}% smaller)`,
    );
  }

  console.log(`\n${pageCount} pages, ${(final.length / 1e6).toFixed(2)} MB`);

  // Read back from disk rather than trusting anything held in memory: the
  // artifact that ships is the one that gets checked.
  if (verify) {
    console.log("\nVerifying against the source reports...");

    const expected = extractSourceTokens(sources);
    // Each filtered element of a drawing is an image paint too (Chrome writes it as one, task 18
    // group 8i), which the source's own count of images does not know: added here, per report.
    const filteredImages = sources.map(filteredElements);
    expected.expectedImages += filteredImages.reduce((a, b) => a + b, 0);
    collectGarbage();
    const observed = await readPdf(
      candidatePdf,
      sources.some((s) => drawnSvgs(s).length > 0),
    );
    collectGarbage(); // reading every page's operators and text leaves most of it behind
    // Where each report starts, by its member heading or, when it prints none, by its own opening
    // words (2026-11-11): the core finds them, and every check below cuts the PDF there.
    const located = findReportStarts(sources, observed.pageTexts);
    if (located.starts) observed.headingPages = located.starts.map((p) => p + 1);
    const perReport = compareEachReport(sources, observed.pageTexts);
    const check = compareAgainstPdf(expected, observed, entries.length);

    console.log(
      `  checked:  ${expected.words.size} words, ${expected.numbers.size} numbers ` +
        `from ${entries.length} source(s)`,
    );
    console.log(
      `  missing:  ${check.missingWords.length} word(s), ${check.missingNumbers.length} number(s)`,
    );
    if (check.missingWords.length) console.log(`    ${check.missingWords.slice(0, 12).join(", ")}`);
    if (check.missingNumbers.length) {
      console.log(`    ${check.missingNumbers.slice(0, 12).join(", ")}`);
    }

    // The set-wide check above cannot see a value lost from one report but present in another;
    // this one checks every report against its own part of the PDF (verification.md, limit 1).
    const short = perReport.reports.filter((r) => r.missingWords.length || r.missingNumbers.length);
    if (!perReport.checked) {
      console.log(`  per-report: NOT checked -- ${perReport.reason}`);
      check.failures.push(`per-report check could not run: ${perReport.reason}`);
    } else if (short.length === 0) {
      console.log(
        `  per-report: ${entries.length}/${entries.length} reports hold all their own words and numbers`,
      );
    } else {
      console.log(
        `  per-report: ${short.length} of ${entries.length} report(s) missing their own content`,
      );
      for (const r of short.slice(0, 10)) {
        const lost = [...r.missingWords, ...r.missingNumbers].slice(0, 8).join(", ");
        console.log(
          `    ${entries[r.report]}: ${r.missingWords.length} word(s), ${r.missingNumbers.length} number(s) -- ${lost}`,
        );
      }
      check.failures.push(
        `content missing from its own report: ${short.map((r) => entries[r.report]).join(", ")}`,
      );
    }
    // Review class B (2026-11-08). Each of these used to pass behind a check that read totals or
    // pages: an image cut by a page break (seen by where it is drawn, so a lost image elsewhere
    // cannot cancel it); each report's own images; a diagram's title without its caption before
    // the page ends, in reading order; text drawn invisibly.
    if (observed.cutImagePages.size > 0) {
      check.failures.push(
        `an image was cut by a page break on page(s) ${[...observed.cutImagePages].join(", ")}`,
      );
    }
    if (observed.hiddenImagePages.size > 0) {
      check.failures.push(
        `an image drawn but not seen (under 2 pt, or mostly clipped) on page(s) ${[...observed.hiddenImagePages].join(", ")}`,
      );
    }
    let imagesCompared = 0;
    /** Every drawn image of every report, raster or SVG (the pixel and drawing checks' total). */
    let imagesDrawn = 0;
    let drawingsCompared = 0;
    let stylesCompared = 0;
    let stylesInSources = 0;
    collectGarbage(); // the word and number checks' working text, before the images and styles
    if (observed.headingPages.length === entries.length) {
      const starts = observed.headingPages;
      for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        const end = i + 1 < starts.length ? starts[i + 1] - 1 : observed.pages;
        // The first report owns the pages before its heading too (as compareEachReport reads it).
        const from = i === 0 ? 0 : starts[i] - 1;
        const drawn = observed.imagesPerPage.slice(from, end).reduce((a, b) => a + b, 0);
        const want = extractSourceTokens([source]).expectedImages + filteredImages[i];
        if (drawn !== want) {
          check.failures.push(`${entries[i]}: ${drawn} image paint(s), ${want} image(s) expected`);
        }
        // And what each one shows (task 18 item 5): the report's drawn images, in order, against
        // the images painted on its own pages, pixel for pixel.
        const painted = observed.paintedImages.filter((q) => q.page > from && q.page <= end);
        // Each drawn image, numbered as the source orders them; an SVG one is drawn as paths, not
        // pixels (measured), and is checked as a drawing below (task 18 8c).
        const expected = drawnImages(source).map((uri, k) => ({ uri, n: k + 1 }));
        imagesDrawn += expected.length;
        const isSvg = (uri: string) => /^data:image\/svg\+xml/i.test(uri);
        const raster = expected.filter((e) => !isSvg(e.uri));
        // Each drawing as its source draws it (task 18 group 8b): its shapes, paths in the PDF; its
        // labels, where they stand. A diagram's drawing was not checked at all -- only that its
        // title and caption were on one page. FIRST since group 8f: a drawing's own <image>s are
        // image paints, matched by where they are painted, so the <img>s pair with the rest.
        const vectors = observed.vectors.filter((v) => v.page > from && v.page <= end);
        const runs = observed.runs.filter((r) => r.page > from && r.page <= end);
        const used = new Set<string>();
        const imagePaints = painted.map((q) => ({
          page: q.page,
          order: q.order,
          m: q.m,
          clips: q.clips,
          alpha: q.alpha,
          width: q.pixels?.width ?? 0,
          height: q.pixels?.height ?? 0,
          pixels: q.pixels,
        }));
        const decoded = new Map<string, Pixels | string>();
        const sizeOf = (uri: string) => {
          const d = decoded.get(uri);
          return d && typeof d !== "string" ? [d.width, d.height] : null;
        };
        /** A drawing compared, its images' pixels too: decoded first, as their size places them. */
        const compareDrawing = async (read: ReturnType<typeof readSvg>, label: string) => {
          for (const img of read.images) {
            if (!decoded.has(img.uri)) decoded.set(img.uri, await decodeSource(img.uri));
            const d = decoded.get(img.uri);
            if (typeof d === "string") check.failures.push(`${label} -- an <image> -- ${d}`);
          }
          imagesDrawn += read.images.length;
          // an feImage's data: image too (task 18 8k)
          for (const f of read.filters)
            for (const p of f.primitives) {
              const href = (p.attrs.href ?? p.attrs["xlink:href"] ?? "").trim();
              if (p.tag === "feimage" && href.startsWith("data:") && !decoded.has(href))
                decoded.set(href, await decodeSource(href));
            }
          const pixelsOf = (uri: string) => {
            const d = decoded.get(uri);
            return d && typeof d !== "string" ? d : null;
          };
          const result = compareSvg(read, vectors, runs, used, imagePaints, sizeOf, pixelsOf);
          for (const match of result.images) {
            const ours = decoded.get(match.uri);
            const theirs = painted.find(
              (q) => q.page === match.page && q.order === match.order,
            )?.pixels;
            const why =
              !ours || typeof ours === "string"
                ? "its source does not decode"
                : !theirs
                  ? "the PDF's image does not decode"
                  : imageDifference(cropPixels(ours, match.crop), theirs);
            if (why !== null)
              check.failures.push(`${label} -- an <image> is not its source's -- ${why}`);
            else imagesCompared++;
          }
          return result;
        };
        // An SVG image: its own document, so only its own stylesheet styles it (the page's do not
        // reach into an image).
        for (const { uri, n } of expected.filter((e) => isSvg(e.uri))) {
          const m = /^data:[^,]*?(;base64)?,(.*)$/is.exec(uri);
          let text = "";
          try {
            text = m?.[1]
              ? new TextDecoder().decode(
                  Uint8Array.from(atob(m[2].replace(/\s+/g, "")), (c) => c.charCodeAt(0)),
                )
              : decodeURIComponent(m?.[2] ?? "");
          } catch {
            check.failures.push(`${entries[i]}: image ${n} (an SVG) does not decode`);
            continue;
          }
          const read = readSvg(text);
          // A drawn image with nothing in it to compare is no match -- it is how a URI read short
          // looked (an empty drawing passes every shape test vacuously).
          if (read.shapes.length === 0 && read.labels.length === 0 && read.unread.length === 0) {
            check.failures.push(
              `${entries[i]}: image ${n} (an SVG) has nothing this check can compare`,
            );
            continue;
          }
          const result = await compareDrawing(read, `${entries[i]}: image ${n} (an SVG)`);
          imagesCompared += result.problems.length === 0 ? 1 : 0;
          drawingsCompared += result.compared;
          for (const problem of result.problems) {
            check.failures.push(`${entries[i]}: image ${n} (an SVG) -- ${problem}`);
          }
        }
        // Every stylesheet of the report, in document order: a browser styles an SVG with all of
        // them -- a <style> inside an inline SVG applies to the whole document, as any other does
        // (and the drawings' own text carries no <style>: style is no content).
        const outerCss = [
          ...source
            .replace(/<!--[\s\S]*?-->/g, "")
            .matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi),
        ]
          .map((m) => m[1])
          .join("\n");
        // ...and the HTML each drawing stands in (group 9): its text inherits from it.
        const around = drawnSvgAncestors(source);
        for (const [k, svg] of drawnSvgs(source).entries()) {
          const label = `${entries[i]}: drawing ${k + 1}`;
          const read = readSvg(svg, outerCss, around[k] ?? []);
          // A drawing whose markup draws something but whose reading sees nothing is never
          // compared at all -- and passed (group 9: a hidden ancestor misread hid every drawing,
          // and the build said "drawings: 0" and PASS). A drawing the report truly hides is not
          // here: the reader's view of the page leaves it out before this.
          const reads =
            read.shapes.length +
            read.labels.length +
            read.images.length +
            read.filters.length +
            read.foreign.length;
          const drawable = svg.replace(
            /<(defs|clipPath|mask|pattern|marker|symbol|filter|linearGradient|radialGradient)(?=[\s/>])[\s\S]*?<\/\1\s*>/gi,
            "",
          );
          if (reads === 0 && read.unread.length === 0 && DRAWS.test(drawable)) {
            check.failures.push(`${label} -- it draws, but nothing in it reads as visible`);
            continue;
          }
          const result = await compareDrawing(read, label);
          drawingsCompared += result.compared;
          for (const problem of result.problems) check.failures.push(`${label} -- ${problem}`);
        }
        // Its text in the weight, style, colour and size its source gives it (task 18 group 9b):
        // each word and style, at least as often on its own pages as in its source.
        const styled = styledWords(
          readerBody(source),
          outerCss,
          buildMathRegex(parseDelimiters(source)),
        );
        for (const u of styled.unread)
          check.failures.push(`${entries[i]}: its text's styling is not verified -- ${u}`);
        const compared = compareStyles(styled.words, runs.flatMap(printedWords));
        const misstyled = compared.problems;
        if (misstyled.length > 0)
          check.failures.push(
            `${entries[i]}: text not printed as its source styles it -- ${misstyled.slice(0, 4).join("; ")}${misstyled.length > 4 ? `; and ${misstyled.length - 4} more` : ""}`,
          );
        stylesCompared += compared.judged;
        stylesInSources += styled.words.length;
        // And what each <img> shows (task 18 item 5): the report's drawn images, in order, against
        // the images painted on its own pages that no drawing claimed, pixel for pixel.
        const free = painted.filter((q) => !used.has(`${q.page}:${q.order}:image`));
        for (let k = 0; k < Math.min(free.length, raster.length); k++) {
          const ours = await decodeSource(raster[k].uri);
          const theirs = free[k].pixels;
          const why =
            typeof ours === "string"
              ? ours
              : theirs === null
                ? "the PDF's image does not decode"
                : imageDifference(ours, theirs);
          if (why !== null)
            check.failures.push(
              `${entries[i]}: image ${raster[k].n} is not its source's -- ${why}`,
            );
          else imagesCompared++;
        }
      }
    }
    // The package's order is the reader's: every report after the one before it, by the
    // verification's own reading order (task 18 item 7). The build sorts by its own rule; a change
    // to it, or an assembly that reorders, would otherwise ship a package out of order.
    const misordered = entries.flatMap((name, i) =>
      i > 0 && readingOrder(entries[i - 1], name) > 0 ? [`${entries[i - 1]} before ${name}`] : [],
    );
    if (misordered.length > 0) {
      check.failures.push(`reports out of reading order: ${misordered.slice(0, 5).join("; ")}`);
    }
    // Maths left as prose, its delimiters shown: compareEachReport names each report's declared
    // pair printed around text (task 18 item 1); said here in its own words, as well as missing.
    const printedMaths = perReport.reports.flatMap((r) =>
      r.missingWords
        .filter((w) => w.endsWith(" printed as prose"))
        .map((w) => `${entries[r.report]}: ${w.replace(/ printed as prose$/, "")}`),
    );
    if (printedMaths.length > 0) {
      check.failures.push(
        `maths printed as prose, its delimiters shown -- ${printedMaths.join(", ")}`,
      );
    }
    if (observed.cutDiagramPages.length > 0) {
      check.failures.push(`diagram cut on page(s) ${observed.cutDiagramPages.join(", ")}`);
    }
    // Text too faint to read against what is behind it -- white on the white page, grey on grey --
    // reads as nothing, yet passes every text check (task 18 item 4: measured against the real
    // background, so white on a dark band is read, as a reader reads it).
    if (observed.lowContrastPages.size > 0) {
      check.failures.push(
        `text drawn in white or too faint to read against its background on page(s) ` +
          `${[...observed.lowContrastPages].join(", ")} -- contrast ${observed.lowestContrast.toFixed(2)}:1, under ${MIN_CONTRAST}:1`,
      );
    }
    // Text under an opaque box or image is still in the text layer, so every word check finds it.
    if (observed.coveredTextPages.size > 0) {
      check.failures.push(
        `text covered by a box or image drawn over it on page(s) ${[...observed.coveredTextPages].join(", ")}`,
      );
    }
    if (observed.tinyTextPages.size > 0) {
      check.failures.push(
        `text too small to read on page(s) ${[...observed.tinyTextPages].join(", ")} ` +
          `-- ${observed.smallestText.toFixed(2)} pt, under ${MIN_TEXT_PT} pt`,
      );
    }
    if (observed.invisibleTextPages.size > 0) {
      check.failures.push(
        `text drawn invisibly on page(s) ${[...observed.invisibleTextPages].join(", ")}`,
      );
    }
    console.log(
      `  images:   ${imagesCompared} of ${imagesDrawn} identical to their sources, pixel for pixel (an SVG one, shape for shape)`,
    );
    console.log(
      `  drawings: ${drawingsCompared} shape paint(s) and label(s) as their sources draw them`,
    );
    console.log(
      `  styling:  ${stylesCompared} of ${stylesInSources} word(s) judged in the weight, style, colour and size their sources give (the rest are the word check's: wrapped, or not printed)`,
    );
    console.log(
      `  graphics: ${observed.imagePaints} image paint(s), ${expected.expectedImages} expected; ` +
        `${observed.diagramTitlePages.length} diagram(s) checked` +
        (observed.diagramTitlePages.length === 0
          ? " (none recognised -- diagram check did not run)"
          : check.splitDiagrams.length === 0
            ? ", intact"
            : ", SPLIT"),
    );
    console.log(
      `  legible:  lowest contrast ${observed.lowestContrast.toFixed(1)}:1 (floor ${MIN_CONTRAST}), ` +
        `smallest text ${Number.isFinite(observed.smallestText) ? observed.smallestText.toFixed(2) : "-"} pt (floor ${MIN_TEXT_PT})`,
    );
    console.log(
      `  latex:    ${check.leftoverLatex.length} surviving, ` +
        `${observed.headingPages.length}/${entries.length} reports, ` +
        `${observed.blankPages.length} blank page(s)`,
    );

    if (check.failures.length > 0) {
      console.error("");
      console.error("VERIFICATION FAILED");
      for (const f of check.failures) console.error(`  - ${f}`);
      console.error("");
      console.error("The PDF does not faithfully reproduce its sources. It was NOT given its");
      console.error("final name; it is kept for inspection, with the baked HTML it was made from:");
      console.error(`  ${candidatePdf}`);
      console.error(`  ${htmlPath}`);
      if (zipPath !== null) console.error(`The zip is unchanged.`);
      verificationFailed = true;
    } else {
      console.log("  PASS: every source word and number present, nothing split or unrendered.");
    }
  }

  // The final name only now: verified, or verification turned off by request. Same folder, so a
  // rename, never a copy across drives.
  await haltIfInterrupted();
  if (!verificationFailed && zipPath !== null) {
    zipFailed = !(await addPdfToZip(zipPath, candidatePdf, htmlPath));
  } else if (!verificationFailed) {
    await finalRename(candidatePdf, outputPdf);
    // Discarded only on request, and only after a good build -- on a failed one the baked
    // document is the first thing worth looking at (it used to be deleted before verifying).
    if (!keepHtml) await rt.removeQuietly(htmlPath);
    console.log(`\nCreated ${outputPdf}${verify ? "" : "  (NOT verified: --no-verify)"}`);
    if (keepHtml) console.log(`Kept ${htmlPath}`);
  }
} catch (e) {
  // Said as a message, not a stack trace: the cause (a timeout, a Chrome failure, a full disk) is
  // what the reader needs. Nothing was given its final name.
  console.error(`\nERROR: ${(e as Error).message ?? e}`);
  console.error("Nothing was given its final name.");
  buildFailed = true;
} finally {
  await rt.removeQuietly(workDir, true);
  if (zipPartial !== null) await rt.removeQuietly(zipPartial);
}

// An interrupt held through the final stage: the build has finished; say what it named, and exit
// 130 as any interrupted build does.
if (heldSignal !== null) {
  console.error(
    finalNames.length > 0
      ? `\nInterrupted (${heldSignal}) during the last step, which was finished first. ` +
          `Given its final name:\n${finalNames.map((n) => `  ${n}`).join("\n")}`
      : `\nInterrupted (${heldSignal}) during the last step; nothing was given its final name.`,
  );
  rt.exit(130);
}

if (verificationFailed || zipFailed || buildFailed) rt.exit(1);
