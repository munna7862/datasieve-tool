import type { ParsedCsv } from '../csv/parse.js';

export type Issue = { code: string; severity: 'error' | 'warning'; row?: number; column?: number; message: string };
export type Report = { issues: Issue[]; rowCount: number; columnCount: number; issueCount: number; countsByCode: Record<string, number>; truncated: boolean };
const ISSUE_LIMIT = 1000;
// Browser triage keeps a separate, smaller sample of each known code. The
// existing global report remains unchanged for library and CLI callers.
export const ISSUE_CODES = [
  'empty_file', 'empty_header', 'duplicate_header', 'ragged_row',
  'blank_row', 'duplicate_row', 'cell_whitespace', 'formula_risk',
] as const;
export type IssueCode = typeof ISSUE_CODES[number];
export const CATEGORY_SAMPLE_LIMIT = 100;
type CategorySamples = Partial<Record<IssueCode, Issue[]>>;
export type FormulaRiskOptions = {
  /** Allow plain ASCII signed numeric literals (e.g. -12.34, +5, -1.5e-3) without flagging formula_risk. Default false. */
  allowSignedNumbers?: boolean;
};
export type AnalyzeOptions = FormulaRiskOptions;

const starter = /^[=+@＝＋－＠-]/u;
// Strict ASCII signed decimal / scientific notation only: no operators, commas, spaces inside, or fullwidth signs.
const plainSignedNumber = /^[+-](?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Conservative warning, not a guarantee about spreadsheet behavior. */
export function isFormulaRisk(cell: string, options: FormulaRiskOptions = {}): boolean {
  if (/^[\t\r\n]/u.test(cell)) return true;
  if (!starter.test(cell.trimStart())) return false;
  if (options.allowSignedNumbers && !/[\t\r\n]/u.test(cell)) {
    const spaceTrimmed = cell.replace(/^ +| +$/g, '');
    if (plainSignedNumber.test(spaceTrimmed)) return false;
  }
  return true;
}

export function analyze(parsed: ParsedCsv, options: AnalyzeOptions = {}): Report {
  return collect(parsed, undefined, options);
}

// Internal browser-facing helper: one traversal, fixed per-code sample caps.
// Not re-exported by the public library entry point.
export function analyzeWithSamples(
  parsed: ParsedCsv,
  options: AnalyzeOptions = {},
): { report: Report; samples: CategorySamples } {
  const samples: CategorySamples = {};
  return { report: collect(parsed, samples, options), samples };
}

function collect(parsed: ParsedCsv, samples?: CategorySamples, options: AnalyzeOptions = {}): Report {
  const report: Report = { issues: [], rowCount: Math.max(0, parsed.rows.length - 1), columnCount: parsed.rows[0]?.length ?? 0, issueCount: 0, countsByCode: {}, truncated: false };
  function add(issue: Issue & { code: IssueCode }): void {
    report.issueCount++;
    report.countsByCode[issue.code] = (report.countsByCode[issue.code] ?? 0) + 1;
    if (report.issues.length < ISSUE_LIMIT) report.issues.push(issue);
    else report.truncated = true;
    if (samples) {
      const sample = samples[issue.code] ??= [];
      if (sample.length < CATEGORY_SAMPLE_LIMIT) sample.push(issue);
    }
  }
  if (!parsed.rows.length) add({ code: 'empty_file', severity: 'error', message: 'No CSV records.' });
  const headers = new Set<string>();
  const rows = new Set<string>();
  for (const [index, record] of parsed.rows.entries()) {
    const row = index + 1;
    if (index === 0 && record.length === 0) add({ code: 'empty_header', severity: 'error', row, message: 'Header has no columns.' });
    if (index > 0) {
      if (record.length !== report.columnCount) add({ code: 'ragged_row', severity: 'error', row, message: 'Field count differs from header.' });
      if (record.every(cell => cell.trim() === '')) add({ code: 'blank_row', severity: 'warning', row, message: 'Data record is blank.' });
      else {
        const key = JSON.stringify(record);
        if (rows.has(key)) add({ code: 'duplicate_row', severity: 'warning', row, message: 'Data record exactly repeats an earlier record.' });
        else rows.add(key);
      }
    }
    for (const [i, cell] of record.entries()) {
      const column = i + 1;
      const trimmed = cell.trim();
      if (index === 0) {
        const key = trimmed.toLowerCase();
        if (!key) add({ code: 'empty_header', severity: 'error', row, column, message: 'Column header is empty.' });
        else if (headers.has(key)) add({ code: 'duplicate_header', severity: 'warning', row, column, message: 'Column header repeats an earlier header after trimming and lowercasing.' });
        else headers.add(key);
      }
      if (trimmed !== cell) add({ code: 'cell_whitespace', severity: 'warning', row, column, message: 'Field has leading or trailing whitespace.' });
      if (isFormulaRisk(cell, options)) add({ code: 'formula_risk', severity: 'warning', row, column, message: 'Field may be interpreted as a spreadsheet formula.' });
    }
  }
  return report;
}
