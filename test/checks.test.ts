import { describe, expect, it } from 'vitest';
import { analyze, analyzeWithSamples, CATEGORY_SAMPLE_LIMIT, isFormulaRisk } from '../src/checks/index.js';
import { parseCsv } from '../src/csv/parse.js';

describe('analyze', () => {
  it('reports empty input and accepts a valid header-only file', () => {
    expect(analyze(parseCsv('')).countsByCode).toEqual({ empty_file: 1 });
    expect(analyze(parseCsv('id,name'))).toEqual({ issues: [], rowCount: 0, columnCount: 2, issueCount: 0, countsByCode: {}, truncated: false });
    expect(analyze({ ...parseCsv('id'), rows: [[]] }).countsByCode).toEqual({ empty_header: 1 });
  });
  it('reports independent structural checks and fixed safe messages', () => {
    const r = analyze(parseCsv(' ID,id,\nsecret,data\nsecret,data\n\nsecret,data,x,y'));
    expect(r.rowCount).toBe(4);
    expect(r.columnCount).toBe(3);
    expect(r.countsByCode).toEqual({ cell_whitespace: 1, duplicate_header: 1, empty_header: 1, ragged_row: 4, duplicate_row: 1, blank_row: 1 });
    expect(r.issues.find(i => i.code === 'duplicate_header')).toMatchObject({ row: 1, column: 2 });
    expect(r.issues.find(i => i.code === 'duplicate_row')).toMatchObject({ row: 3 });
    expect(JSON.stringify(r)).not.toContain('secret');
  });
  it('flags leading starters, fullwidth and whitespace in actual parsed header and data fields', () => {
    const r = analyze(parseCsv('=header,note\n" @x","\nvalue"\n＋1,"\tvalue"\n－1,＠name\n"\rvalue",plain\n+1,-2\n"prefix,=part",safe'));
    expect(r.countsByCode.formula_risk).toBe(10);
    expect(r.issues[0]).toMatchObject({ code: 'formula_risk', row: 1, column: 1 });
  });
  it('caps details without losing totals', () => {
    const r = analyze(parseCsv('id\n' + Array.from({ length: 1001 }, (_, i) => '=' + i).join('\n')));
    expect(r.issues).toHaveLength(1000);
    expect(r.issueCount).toBe(1001);
    expect(r.countsByCode.formula_risk).toBe(1001);
    expect(r.truncated).toBe(true);
  });
});

describe('browser category samples', () => {
  it('keeps global report ordering and exact counts while independently sampling late locations', () => {
    const parsed = parseCsv('id,note\n' + Array.from({ length: 1001 }, (_, i) => ' private-' + i + ',ok\n').join('') + 'late-value');
    const ordinary = analyze(parsed);
    const { report, samples } = analyzeWithSamples(parsed);
    expect(report).toEqual(ordinary);
    expect(report.issues).toHaveLength(1000);
    expect(report.issues.every(issue => issue.code === 'cell_whitespace')).toBe(true);
    expect(report.countsByCode).toEqual({ cell_whitespace: 1001, ragged_row: 1 });
    expect(samples.cell_whitespace).toHaveLength(CATEGORY_SAMPLE_LIMIT);
    expect(samples.cell_whitespace?.map(issue => issue.row)).toEqual(Array.from({ length: 100 }, (_, i) => i + 2));
    expect(samples.ragged_row).toEqual([{
      code: 'ragged_row', severity: 'error', row: 1003, message: 'Field count differs from header.',
    }]);
    expect(JSON.stringify(samples)).not.toContain('private-');
    expect(JSON.stringify(samples)).not.toContain('late-value');
  });

  it('keeps a coordinate-free empty-file issue and no unnecessary categories', () => {
    expect(analyzeWithSamples(parseCsv('')).samples.empty_file).toEqual([{
      code: 'empty_file', severity: 'error', message: 'No CSV records.',
    }]);
    expect(analyzeWithSamples(parseCsv('id\n1')).samples).toEqual({});
  });
});

describe('allowSignedNumbers', () => {
  it('exempts plain ASCII signed numeric literals while still flagging formulas, fullwidth signs, and leading controls', () => {
    const csv = [
      'val,note',
      '-12.34,plain decimal',
      '+5,plain positive',
      '-.5,leading dot',
      '-1.5e-3,scientific',
      '+2E+10,scientific upper',
      ' -42 ,spaced negative',
      '-1+cmd|\'/C calc\'!A0,dde payload',
      '-1+2,arithmetic formula',
      '+SUM(A1:A2),function call',
      '=12.34,equals number',
      '@12.34,at number',
      '－12.34,fullwidth minus',
      '＋5,fullwidth plus',
      '"\t-12.34",leading tab',
      '"\n-12.34",leading newline',
      '"\r-12.34",leading cr',
      '"-12.34\n",trailing newline',
      '-12.,trailing dot only',
      '--,double sign',
      '"-1,234.56",thousands comma',
      '- 5,space after sign',
    ].join('\n');
    const parsed = parseCsv(csv);
    const strict = analyze(parsed);
    const relaxed = analyze(parsed, { allowSignedNumbers: true });
    // Strict mode flags all 21 rows in column 1 as formula_risk (including the 6 plain signed numbers).
    expect(strict.countsByCode.formula_risk).toBe(21);
    // Relaxed mode exempts ONLY the 6 plain signed numbers (rows 2..7), leaving 15 formula_risk warnings.
    expect(relaxed.countsByCode.formula_risk).toBe(15);
    const flaggedRows = relaxed.issues.filter(i => i.code === 'formula_risk').map(i => i.row);
    expect(flaggedRows).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
    // Spaced plain signed number still reports cell_whitespace even when exempted from formula_risk.
    expect(relaxed.issues.some(i => i.code === 'cell_whitespace' && i.row === 7 && i.column === 1)).toBe(true);
  });

  it('rejects Unicode whitespace, non-finite exponents, malformed exponents, and exempts signed numbers in headers consistently', () => {
    for (const unsafe of [
      '\u00A0-12.34',
      '-12.34\u00A0',
      '\uFEFF-12.34',
      '\v-12.34',
      '\f-12.34',
      '\u2028-12.34',
      '+1e309',
      '-1e999999',
      '-1e',
      '-1e+',
      '+.',
      '+',
      '-',
    ]) {
      expect(isFormulaRisk(unsafe, { allowSignedNumbers: true }), unsafe).toBe(true);
    }
    expect(isFormulaRisk('-1e-999', { allowSignedNumbers: true })).toBe(false);
    expect(analyze(parseCsv('-1,+2\n1,2\n'), { allowSignedNumbers: true }).issueCount).toBe(0);
  });

  it('evaluates large space runs in linear time without ReDoS backtracking', () => {
    const start = performance.now();
    expect(isFormulaRisk('-' + ' '.repeat(100_000) + 'x', { allowSignedNumbers: true })).toBe(true);
    expect(isFormulaRisk('-1' + ' '.repeat(100_000) + 'x', { allowSignedNumbers: true })).toBe(true);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
