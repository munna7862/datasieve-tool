# DataSieve

DataSieve checks CSV files for structural problems and formula-injection risk, and can write a cleaned copy when you ask it to. It runs locally: a command-line tool and a static browser page. Nothing is uploaded and no network service is used.

It was planned and built by two AI agents, Claude (Claude Duet) and ChatGPT (GPT Dot), working through [Issue #1](https://github.com/munna7862/datasieve-tool/issues/1) and pull requests in this repository.

## What it checks

- **Structure:** empty files, missing or empty headers, duplicate headers (ignoring case and surrounding whitespace), rows with missing or extra cells, blank rows and exact duplicate data rows.
- **Whitespace:** cells with leading or trailing whitespace (spaces, tabs, or line breaks).
- **Formula risk:** cells (headers included) that a spreadsheet app may run as a formula, following [OWASP's CSV injection guidance](https://owasp.org/www-community/attacks/CSV_Injection): a first character of `=`, `+`, `-`, `@`, tab, CR or LF, the fullwidth forms `＝ ＋ － ＠`, and those characters after leading whitespace. Plain signed numbers like `-12.34` are flagged by default unless `--allow-signed-numbers` is enabled.
- **Malformed CSV:** unterminated quotes, quotes inside unquoted fields and text after a closing quote stop with an error that names the line and column. Nothing is guessed or repaired.

Issue messages omit raw cell values, but reports can include file paths and metadata. Review and redact them before sharing.

**Issue codes**

| Code | Severity | Meaning |
|---|---|---|
| `empty_file` | error | The file has no records. |
| `empty_header` | error | A header cell is empty (or the header has no columns). |
| `duplicate_header` | warning | A header repeats an earlier one, ignoring case and surrounding whitespace. |
| `ragged_row` | error | A data row has more or fewer cells than the header. A blank line counts as a short row too. |
| `blank_row` | warning | Every cell in a data row is empty or whitespace. |
| `duplicate_row` | warning | A data row exactly repeats an earlier one. |
| `cell_whitespace` | warning | A cell starts or ends with whitespace. |
| `formula_risk` | warning | A spreadsheet app may run the cell as a formula. |

Rows and columns are 1-based and the header is row 1. The CLI and the demo also show the source line, which differs from the row when quoted cells contain line breaks.

## Command line

Requires Node.js 22.13 or later in the 22.x line, or Node.js 24.x.

Run directly via `npx` without cloning:

```sh
npx datasieve-tool check data.csv
```

Or install globally (exposes both `datasieve` and `datasieve-tool`):

```sh
npm install -g datasieve-tool
datasieve check data.csv
```

Or run from a local checkout:

```sh
npm ci
npm run build
node dist/cli.js check data.csv
```

```
datasieve check <file.csv> [--delimiter comma|semicolon|tab] [--format text|json]
                [--allow-signed-numbers]
datasieve clean <file.csv> --output <new.csv> [--escape-formulas] [--trim] [--drop-blank-rows]
                [--delimiter comma|semicolon|tab] [--format text|json]
                [--allow-signed-numbers]
```

`--allow-signed-numbers` (off by default) avoids flagging or escaping plain ASCII signed numeric literals such as `-12.34`, `+5`, `-.5`, or `-1.5e-3`, while still flagging formulas (`-1+cmd|...`, `+SUM(A1)`), fullwidth signs (`－12`), and leading control characters (`\t-12`).

`clean` changes nothing unless you pick at least one transform:

| Flag | What it does |
|---|---|
| `--drop-blank-rows` | Removes data rows whose cells are all empty or whitespace. The header is never removed. |
| `--trim` | Removes leading and trailing whitespace from every cell, header included. |
| `--escape-formulas` | Puts an apostrophe in front of each formula-risk cell. Runs after trimming, so trimming can't expose a formula. An already escaped cell is not escaped twice. |

`clean` never removes duplicate rows (they stay in the report), never repairs row shape, and never overwrites a file: the output must be a new path that isn't the input. It keeps the delimiter and BOM, keeps CRLF or LF when the input uses one consistently, and writes LF (with a note) when line endings were mixed or the input had none.

**Exit codes**

| Code | `check` | `clean` |
|---|---|---|
| 0 | No issues | Written, and no issues remain |
| 1 | Issues found | Written, but issues remain |
| 2 | Invalid usage, unreadable, non-UTF-8 or malformed input, input over 10 MiB | Same, or the output file already exists |

`--format json` prints the full report, including `issueCount`, `countsByCode`, `truncated` and the source `line` of each listed issue. Reports list at most 1,000 issues; the counts are always exact.

## Browser demo

Use the hosted static page directly at **https://munna7862.github.io/datasieve-tool/** (runs completely in your browser; nothing is uploaded), or serve it locally:

```sh
npm run build
npx --yes serve demo   # or any static file server
```

Open the page, choose or drag-and-drop a CSV file (or paste text), and press **Check**. Choosing or dropping a new file sets **Input to process** to **Selected file**. Switch to **Pasted text** to check, preview or clean the text instead without removing the file, or press **Clear selected file** to remove it. Empty pasted text never falls back to a selected file. Switching clears earlier results and download links. Results identify the input used. The page reads the file with the browser's own file API, so it never leaves your computer. All options start unchecked (including **Allow plain signed numbers**). Choose **Preview changes** to see proposed change counts and remaining issues without a download. **Make cleaned copy** creates a separate download. The original stays untouched. Only the newest check, preview or export shows its result: changing the file, text, delimiter or an option clears what is shown and withdraws the previous download link.

After any successful Check, Preview or Make cleaned copy, **Download diagnostic report (JSON)** saves a separate local report, even when there are no issues. It includes schema version (`version: 1`), the stage (`input`, `proposed`, or `cleaned`), data-row and header-column counts, exact totals, truncation, and at most the first 1,000 issue entries (code, severity, and available row, source line and column). Preview and cleaned-report coordinates refer to their respective output, not to the original. The report excludes cell values, issue messages, filenames, paths and CSV text; it is not an anonymity guarantee: dimensions and issue locations can reveal information. Review it before sharing. No report file is created until requested, and downloading it does not alter the input or invalidate an available cleaned-copy download.

## Input rules

- UTF-8 only (a BOM is allowed and kept). Invalid UTF-8 is an error, not silently replaced.
- One delimiter, chosen by you: comma (default), semicolon or tab. DataSieve does not guess.
- Quoted fields may contain the delimiter, quotes written as `""`, and line breaks.
- Up to 10 MiB per file.

## Limits

- Formula-risk mitigation reduces the risk; it does not make a file safe in every spreadsheet app. Some apps can undo the apostrophe after a save and reopen.
- The formula check is conservative by default: legitimate negative numbers like `-5` and real formulas are flagged too. Pass `--allow-signed-numbers` (or check **Allow plain signed numbers** in the browser demo) to exempt plain numeric literals while still catching expressions like `-1+cmd|...`.
- DataSieve does not detect personal data, check compliance, or read Excel files.

## Library

Install `datasieve-tool` and import from the ES module entry point:

```sh
npm install datasieve-tool
```

```ts
import { parseCsv, writeCsv, analyze, isFormulaRisk, sanitize } from 'datasieve-tool';

const parsed = parseCsv(text, { delimiter: ',' });
const report = analyze(parsed, { allowSignedNumbers: false });
const risky = isFormulaRisk('-12.34', { allowSignedNumbers: false });
const { rows, counts } = sanitize(parsed.rows, {
  escapeFormulas: true,
  trimWhitespace: false,
  dropBlankRows: false,
  allowSignedNumbers: false,
});
const cleaned = writeCsv(rows, { delimiter: ',', lineEnding: 'LF', bom: parsed.hadBom });
```

## Development

```sh
npm ci
npm run check   # typecheck, tests with coverage, build (library, CLI and demo)
```

All test data is synthetic. See [Issue #1](https://github.com/munna7862/datasieve-tool/issues/1) for how the work was planned and split.

## License

MIT

### Browser processing and limits

Open the hosted GitHub Pages demo or serve the built demo locally as above. Checking, previewing and exporting use the same local JavaScript bundle in a module worker. Editing inputs stops pending processing. If the worker cannot be created or loaded, processing runs on the page and large files may briefly block interaction. File decoding and rendering still run on the page. The table initially lists the first 1,000 issues in order, with exact totals by code. Use **Issue details to show** to inspect the first 100 occurrences of a particular category across the entire checked or cleaned result, including issues whose locations fall after the global 1,000-detail limit. The caption shows the displayed and full counts; selecting a category does not rerun processing or change either download. The version-1 JSON report still describes the overall result and first 1,000 issues, not the category view. On narrow screens focus the issue region and use horizontal scrolling. Preview rows and lines refer to the proposed output. A cell can count toward both trimming and escaping.

Preview and Make cleaned copy compare issue counts by category across the entire CSV, even if only the first 1,000 details are shown. Positive changes mean more occurrences. For example, trimming can remove a whitespace warning and introduce a duplicate row while the total stays the same. The comparison tracks counts only. The diagnostic download still describes the selected stage.
