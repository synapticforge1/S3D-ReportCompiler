# Where the test data comes from

Everything committed here is redistributed by a clone, so each fixture says what it is and whose
(workspace letter H49, 2026-12-22). None of it is in the JSR or npm package. The sources (`.ts`, and
`browser_example.html`) open with their own copyright and licence lines, checked by `bun run headers`.

| Data | Made by | Licence |
|---|---|---|
| `HTMLFilesToBeCompiled/` (13 reports) | SkyCiv's software (exported reports); then `scripts/sanitize-report.ts` | see below |
| `native/gate_post_model.html` | the suite's own `modelReport(120)`, synthetic | MIT, as this repository |
| `jpeg/` | one synthetic picture, through libjpeg-turbo 2.1.5's `cjpeg` and `jpegtran` ([jpeg/README.md](jpeg/README.md)) | MIT, as this repository; the tools' licence does not reach their output |

## The SkyCiv sample reports

`HTMLFilesToBeCompiled/member_<n>_report.html` are reports exported from SkyCiv. The calculations are as
exported; the Project Name, Designer and Project Notes fields were replaced by placeholders.

- **SkyCiv's own material inside each file:** the page template -- its style sheets, one short inline
  script (about 2 KB), the MathJax settings, the section drawing and the embedded figure. It is
  **not** covered by this repository's MIT licence. No licence statement is in the files, and none
  is recorded here: what SkyCiv's terms allow for publishing exported reports has not been checked.
- **Named by URL only, not copied:** jQuery 1.9.1, MathJax 2.6, Font Awesome 4.7.0 and SkyCiv's
  `section-svg` script. The build removes these references and never loads them.
- The files are read back byte for byte, so nothing is added to them: this note is their notice.
