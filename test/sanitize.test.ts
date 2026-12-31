import { expect, it } from 'vitest';
import { sanitize } from '../src/sanitize.js';
import { parseCsv } from '../src/csv/parse.js';
import { writeCsv } from '../src/csv/write.js';

it('trims before escaping, preserves header, and drops data-only blank rows without mutation', () => {
  const source = Object.freeze([Object.freeze([' =head', ' name ']), Object.freeze(['\t', ' ']), Object.freeze([' ＝data ', 'a,b"c\nline']), Object.freeze(['safe', "'=already"])]);
  const options = { escapeFormulas: true, trimWhitespace: true, dropBlankRows: true };
  const clean = sanitize(source, options);
  expect(clean).toEqual({ rows: [["'=head", 'name'], ["'＝data", 'a,b"c\nline'], ['safe', "'=already"]], counts: { blankRowsDropped: 1, cellsTrimmed: 3, formulaCellsEscaped: 2 } });
  expect(source[0]).toEqual([' =head', ' name ']);
  expect(sanitize(clean.rows, options)).toEqual({ rows: clean.rows, counts: { blankRowsDropped: 0, cellsTrimmed: 0, formulaCellsEscaped: 0 } });
  expect(parseCsv(writeCsv(clean.rows, { delimiter: ',', lineEnding: 'LF' })).rows).toEqual(clean.rows);
});
it('never drops a blank header, and defaults no actions when every option is off', () => {
  const rows = [[' '], ['\t'], ['=1'], ['=1']];
  expect(sanitize(rows, { trimWhitespace: false, dropBlankRows: true, escapeFormulas: false }).rows).toEqual([[' '], ['=1'], ['=1']]);
  const untouched = sanitize(rows, { trimWhitespace: false, dropBlankRows: false, escapeFormulas: false });
  expect(untouched.rows).toEqual(rows);
  expect(untouched.rows[0]).not.toBe(rows[0]);
  expect(untouched.counts).toEqual({ blankRowsDropped: 0, cellsTrimmed: 0, formulaCellsEscaped: 0 });
});
it('escapes leading controls without trimming and preserves ragged records', () => {
  expect(sanitize([['a','b'], ['\ttext'], ['\ntext','＠x','safe']], { escapeFormulas: true, trimWhitespace: false, dropBlankRows: false })).toEqual({
    rows: [['a','b'], ["'\ttext"], ["'\ntext","'＠x",'safe']], counts: { blankRowsDropped: 0, cellsTrimmed: 0, formulaCellsEscaped: 3 },
  });
});
it('skips escaping plain signed numbers when allowSignedNumbers is enabled while escaping formula payloads', () => {
  const rows = [
    ['amount', 'expr'],
    ['-12.34', "-1+cmd|'/C calc'!A0"],
    [' +5 ', '\t-9.5'],
  ];
  expect(
    sanitize(rows, { escapeFormulas: true, trimWhitespace: true, dropBlankRows: false, allowSignedNumbers: true }),
  ).toEqual({
    rows: [
      ['amount', 'expr'],
      ['-12.34', "'-1+cmd|'/C calc'!A0"],
      ['+5', '-9.5'],
    ],
    counts: { blankRowsDropped: 0, cellsTrimmed: 2, formulaCellsEscaped: 1 },
  });
  // Without trimming, leading tab before a number is still escaped.
  expect(
    sanitize([['x'], ['\t-9.5']], { escapeFormulas: true, trimWhitespace: false, dropBlankRows: false, allowSignedNumbers: true }),
  ).toEqual({
    rows: [['x'], ["'\t-9.5"]],
    counts: { blankRowsDropped: 0, cellsTrimmed: 0, formulaCellsEscaped: 1 },
  });
});
