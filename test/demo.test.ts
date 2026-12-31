// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkText, cleanText, mount, processJob, type Processor } from '../demo/app.js';

const html = readFileSync(resolve(process.cwd(), 'demo/index.html'), 'utf8');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
let blobs: Blob[] = [];
let revoked: string[] = [];

function load(process?: Processor): void {
  document.documentElement.innerHTML = html.replace(/^<!doctype html>\s*<html[^>]*>/i, '').replace(/<\/html>\s*$/i, '');
  blobs = [];
  revoked = [];
  mount(
    document,
    (blob) => {
      blobs.push(blob);
      return `blob:test/${blobs.length}`;
    },
    (url) => revoked.push(url),
    process,
  );
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function paste(text: string): void {
  $<HTMLTextAreaElement>('text').value = text;
}
async function press(id: 'check' | 'clean' | 'preview'): Promise<void> {
  if (id === 'check') $<HTMLFormElement>('check-form').dispatchEvent(new Event('submit', { cancelable: true }));
  else $<HTMLButtonElement>(id).click();
  await flush();
  await flush();
}

describe('demo page markup', () => {
  beforeEach(() => load());

  it('labels every control and announces results politely', () => {
    for (const control of Array.from(document.querySelectorAll('input, select, textarea'))) {
      const id = control.getAttribute('id');
      const labelled = (id && document.querySelector(`label[for="${id}"]`)) || control.closest('label');
      expect(labelled, `control #${id}`).toBeTruthy();
    }
    expect($('status').getAttribute('role')).toBe('status');
    expect($('status').getAttribute('aria-live')).toBe('polite');
    expect(document.querySelectorAll('#issues th[scope="col"]')).toHaveLength(5);
  });

  it('starts with every cleaning and formula option unchecked', () => {
    for (const id of ['allow-signed-numbers', 'escape-formulas', 'trim', 'drop-blank-rows']) {
      expect($<HTMLInputElement>(id).checked).toBe(false);
    }
  });

  it('loads no remote resources and blocks network requests', () => {
    expect(html).not.toMatch(/(src|href)="https?:/);
    expect(html).toContain("connect-src 'none'");
  });
});

describe('demo behavior', () => {
  beforeEach(() => load());

  it('asks for input when nothing is given', async () => {
    await press('check');
    expect($('status').textContent).toBe('Choose a file or paste some CSV text first.');
    expect($('status').className).toBe('error');
  });

  it('reports a clean file', async () => {
    paste('id,name\n1,Asha\n');
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
    expect($<HTMLTableElement>('issues').hidden).toBe(true);
  });

  it('lists issues with source lines and never renders cell text as HTML', async () => {
    paste('id,note\n1,"a\nb"\n2,=<img src=x onerror=alert(1)>\n');
    await press('check');
    expect($('status').textContent).toBe('2 data rows, 2 columns. 1 issue found.');
    const cells = Array.from(document.querySelectorAll('#issues tbody td')).map((td) => td.textContent);
    expect(cells).toEqual(['3 (line 4)', '2', 'warning', 'formula_risk', 'Field may be interpreted as a spreadsheet formula.']);
    expect(document.querySelector('#issues img')).toBeNull();
    expect($('issues-caption').textContent).toBe('Issues: 1 issue');
  });

  it('uses the chosen delimiter', async () => {
    paste('a;b\n1;2\n');
    $<HTMLSelectElement>('delimiter').value = ';';
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
    $<HTMLSelectElement>('delimiter').value = 'tab';
    paste('a\tb\n1\t2\n');
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
  });

  it('shows parse errors with line and column', async () => {
    paste('a\n"open\n');
    await press('check');
    expect($('status').textContent).toBe('Unterminated quoted field (line 2, column 1)');
  });

  it('refuses to clean without a chosen change', async () => {
    paste('a\n=1\n');
    await press('clean');
    expect($('status').textContent).toBe('Choose at least one change for the cleaned copy.');
    expect(blobs).toHaveLength(0);
  });

  it('makes a cleaned copy for download', async () => {
    paste('id,cmd\n1, =calc\n');
    $<HTMLInputElement>('escape-formulas').checked = true;
    $<HTMLInputElement>('trim').checked = true;
    await press('clean');
    expect($('status').textContent).toBe(
      'Cleaned copy ready. Blank rows removed: 0. Cells trimmed: 1. Formula cells escaped: 1. Issues before: 2. Issues after: 0. Changed cells no longer hold their original values.',
    );
    expect($<HTMLParagraphElement>('download-wrap').hidden).toBe(false);
    expect($<HTMLAnchorElement>('download').getAttribute('href')).toBe('blob:test/1');
    expect(await blobs[0]?.text()).toBe("id,cmd\n1,'=calc\n");
  });

  it('omits changed-cell warning when only dropping blank rows and notes normalized line endings', async () => {
    paste('id,name\r\n,\n1,Asha\n');
    $<HTMLInputElement>('drop-blank-rows').checked = true;
    await press('clean');
    expect($('status').textContent).toBe(
      'Cleaned copy ready. Blank rows removed: 1. Cells trimmed: 0. Formula cells escaped: 0. Issues before: 1. Issues after: 0. Line endings were mixed; output uses LF.',
    );
    expect($('status').textContent).not.toContain('Changed cells no longer hold');
    paste('id,name');
    await press('preview');
    expect($('status').textContent).toContain('Input had no line endings; output uses LF.');
  });

  it('reads a chosen file before pasted text, and rejects invalid UTF-8', async () => {
    paste('ignored\n=1\n');
    const input = $<HTMLInputElement>('file');
    const good = new File(['a,b\n1,2\n'], 'good.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [good], configurable: true });
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
    const bad = new File([new Uint8Array([0x61, 0xff])], 'bad.csv');
    Object.defineProperty(input, 'files', { value: [bad], configurable: true });
    await press('check');
    expect($('status').textContent).toBe('bad.csv is not valid UTF-8 text');
  });

  it('rejects files over 10 MiB before reading them', async () => {
    const big = { name: 'big.csv', size: 10 * 1024 * 1024 + 1, arrayBuffer: () => Promise.reject(new Error('read')) };
    Object.defineProperty($('file'), 'files', { value: [big], configurable: true });
    await press('check');
    expect($('status').textContent).toBe('big.csv is 10485761 bytes; the limit is 10485760 bytes (10 MiB)');
  });
});

/** A file whose contents arrive only when the test says so. */
function deferredFile(name: string, text: string) {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const bytes = new TextEncoder().encode(text);
  const file = {
    name,
    size: bytes.length,
    arrayBuffer: () =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        settle = { resolve: () => resolve(bytes.buffer as ArrayBuffer), reject };
      }),
  };
  return { file, resolve: () => settle.resolve(), reject: (e: Error) => settle.reject(e) };
}
function choose(file: unknown, notify = true): void {
  const input = $<HTMLInputElement>('file');
  Object.defineProperty(input, 'files', { value: file === undefined ? [] : [file], configurable: true });
  if (notify) input.dispatchEvent(new Event('change'));
}
function setDelimiter(value: string, notify = true): void {
  const select = $<HTMLSelectElement>('delimiter');
  select.value = value;
  if (notify) select.dispatchEvent(new Event('change'));
}

describe('demo with slow file reads', () => {
  beforeEach(() => load());

  it('lets only the newest action render when an older read finishes last', async () => {
    const a = deferredFile('a.csv', 'id,cmd\n1,=calc\n');
    choose(a.file);
    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('clean');
    expect($('status').textContent).toBe('Working…');

    choose(new File(['x;y\n1;2\n'], 'b.csv'));
    setDelimiter(';');
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');

    a.resolve();
    await flush();
    await flush();
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
    expect(blobs).toHaveLength(0);
    expect($<HTMLParagraphElement>('download-wrap').hidden).toBe(true);
  });

  it('ignores a late failure from an older read', async () => {
    const a = deferredFile('a.csv', 'a\n');
    choose(a.file);
    await press('check');
    choose(new File(['a,b\n1,2\n'], 'b.csv'));
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
    a.reject(new Error('read failed'));
    await flush();
    await flush();
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
    expect($('status').className).toBe('');
  });

  it('drops a pending result when the input or options change before it arrives', async () => {
    const a = deferredFile('a.csv', 'a,b\n1,2\n');
    choose(a.file);
    await press('check');
    setDelimiter(';');
    a.resolve();
    await flush();
    await flush();
    expect($('status').textContent).toBe('');
    expect($<HTMLTableElement>('issues').hidden).toBe(true);
  });

  it('uses the delimiter chosen when the action started', async () => {
    const a = deferredFile('a.csv', 'a,b\n1,2\n');
    choose(a.file);
    await press('check');
    setDelimiter(';', false);
    a.resolve();
    await flush();
    await flush();
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
  });

  it('revokes the previous download when the input changes or a new action starts', async () => {
    paste('a\n=1\n');
    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('clean');
    expect($<HTMLAnchorElement>('download').getAttribute('href')).toBe('blob:test/1');

    $<HTMLTextAreaElement>('text').dispatchEvent(new Event('input'));
    expect(revoked).toEqual(['blob:test/1']);
    expect($<HTMLParagraphElement>('download-wrap').hidden).toBe(true);
    expect($<HTMLAnchorElement>('download').hasAttribute('href')).toBe(false);
    expect($('status').textContent).toBe('');

    await press('clean');
    expect($<HTMLAnchorElement>('download').getAttribute('href')).toBe('blob:test/2');
    $<HTMLInputElement>('trim').dispatchEvent(new Event('change'));
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2']);

    await press('clean');
    await press('check');
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2', 'blob:test/3']);
    expect($<HTMLParagraphElement>('download-wrap').hidden).toBe(true);
  });

  it('rejects oversized pasted text before encoding it', async () => {
    const encode = TextEncoder.prototype.encode;
    let calls = 0;
    TextEncoder.prototype.encode = function (input?: string) {
      calls += 1;
      return encode.call(this, input);
    };
    try {
      paste('a'.repeat(10 * 1024 * 1024 + 1));
      await press('check');
    } finally {
      TextEncoder.prototype.encode = encode;
    }
    expect($('status').textContent).toBe('The pasted text is over the limit of 10485760 bytes (10 MiB)');
    expect(calls).toBe(0);
  });
});

describe('demo helpers', () => {
  it('keeps CRLF and BOM when cleaning, and writes LF otherwise', () => {
    const crlf = cleanText('\uFEFFa\r\n=1\r\n', ',', { escapeFormulas: true, trimWhitespace: false, dropBlankRows: false });
    expect(crlf.text).toBe("\uFEFFa\r\n'=1\r\n");
    expect(crlf.lineEnding).toBe('CRLF');
    const mixed = cleanText('a\r\nb\n', ',', { escapeFormulas: false, trimWhitespace: true, dropBlankRows: false });
    expect(mixed.lineEnding).toBe('LF');
    expect(checkText('x\n', ',').report.rowCount).toBe(0);
  });
});

describe('cleaning preview', () => {
  beforeEach(() => load());

  it('requires opt-in and shows counts without creating output or changing input', async () => {
    const source = 'id,cmd\n1, =synthetic\n,\n';
    paste(source);
    await press('preview');
    expect($('status').className).toBe('error');
    for (const id of ['trim', 'escape-formulas', 'drop-blank-rows']) {
      $<HTMLInputElement>(id).checked = true;
    }
    await press('preview');
    expect($('status').textContent).toContain('Blank rows removed: 1. Cells trimmed: 1. Formula cells escaped: 1.');
    expect($('status').textContent).toContain('Issues after: 0.');
    expect($('status').textContent).not.toContain('synthetic');
    expect($<HTMLTextAreaElement>('text').value).toBe(source);
    expect(blobs).toHaveLength(0);
    await press('clean');
    await press('preview');
    expect(revoked).toEqual(['blob:test/1']);
    expect($('download').hasAttribute('href')).toBe(false);
  });

  it('retains exact totals beyond the diagnostic cap', async () => {
    paste('value\n' + '=x\n'.repeat(1002));
    await press('check');
    expect($('totals').textContent).toContain('formula risk 1002');
    expect($('issues-caption').textContent).toContain('first 1000 of 2003');
    expect(document.querySelectorAll('#issues tbody tr')).toHaveLength(1000);
  });
});

it('aborts superseded processing and ignores a late export even if cancellation loses the race', async () => {
  let finish!: () => void;
  let oldSignal!: AbortSignal;
  load(async (job, signal) => {
    if (!job.options) return processJob(job);
    oldSignal = signal;
    await new Promise<void>(resolve => { finish = resolve; });
    return processJob(job);
  });
  paste('a\n x\n');
  $<HTMLInputElement>('trim').checked = true;
  await press('clean');
  expect($('status').textContent).toBe('Working…');
  await press('check');
  expect(oldSignal.aborted).toBe(true);
  finish();
  await flush();
  expect(blobs).toHaveLength(0);
  expect($('totals').textContent).toBe('cell whitespace 1');
  expect($('details').hidden).toBe(false);
});

describe('explicit diagnostic report download', () => {
  beforeEach(() => load());

  async function report(): Promise<unknown> {
    $('report-download').click();
    return JSON.parse(await blobs.at(-1)!.text());
  }

  it('exports a field allowlist and maps multiline input to its source line without exposing values or filename', async () => {
    choose(new File(['id,note\n1,"private-cell\nsecond-line"\n2,=private-formula\n'], 'private-file.csv'));
    await press('check');
    expect($('report-wrap').hidden).toBe(false);
    expect($('report-stage').textContent).toContain('original input');
    expect(blobs).toHaveLength(0);
    expect(await report()).toEqual({
      version: 1, stage: 'input', rowCount: 2, columnCount: 2, issueCount: 1,
      countsByCode: { formula_risk: 1 }, truncated: false,
      issues: [{ code: 'formula_risk', severity: 'warning', row: 3, line: 4, column: 2 }],
    });
    expect(await blobs[0]!.text()).not.toContain('private');
    expect(blobs[0]!.type).toBe('application/json;charset=utf-8');
    expect($<HTMLAnchorElement>('report-link').download).toBe('datasieve-report.json');
  });

  it('reports proposed and cleaned coordinates, including a zero-issue outcome, without invalidating the CSV download', async () => {
    paste('id,note\n,\n1,=private-cell\n');
    $<HTMLInputElement>('drop-blank-rows').checked = true;
    await press('preview');
    expect($('report-stage').textContent).toContain('proposed output');
    expect(blobs).toHaveLength(0);
    expect(await report()).toMatchObject({
      stage: 'proposed', rowCount: 1, issueCount: 1,
      issues: [{ code: 'formula_risk', row: 2, line: 2, column: 2 }],
    });
    expect(await blobs[0]!.text()).not.toContain('private-cell');
    expect($('download-wrap').hidden).toBe(true);

    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('clean');
    expect(revoked).toEqual(['blob:test/1']);
    expect($('report-stage').textContent).toContain('cleaned output');
    const csvHref = $('download').getAttribute('href');
    expect(await report()).toEqual({
      version: 1, stage: 'cleaned', rowCount: 1, columnCount: 2, issueCount: 0,
      countsByCode: {}, truncated: false, issues: [],
    });
    expect($('download').getAttribute('href')).toBe(csvHref);
    expect(await blobs[1]!.text()).toContain("'=private-cell");
    expect(await blobs[2]!.text()).not.toContain('private-cell');
    expect(await report()).toMatchObject({ stage: 'cleaned' });
    expect(revoked).toEqual(['blob:test/1', 'blob:test/3']);
    expect($('download').getAttribute('href')).toBe(csvHref);
  });

  it('retains exact totals with the first 1,000 details and explicitly reports truncation', async () => {
    paste('value\n' + '=private\n'.repeat(1002));
    await press('check');
    const result = await report() as { issueCount: number; countsByCode: Record<string, number>; truncated: boolean; issues: unknown[] };
    expect(result.issueCount).toBe(2003);
    expect(result.countsByCode).toEqual({ formula_risk: 1002, duplicate_row: 1001 });
    expect(result.truncated).toBe(true);
    expect(result.issues).toHaveLength(1000);
    expect(await blobs[0]!.text()).not.toContain('private');
  });

  it('includes file-level diagnostics without inventing row or column coordinates', async () => {
    choose(new File([''], 'empty.csv'));
    await press('check');
    expect(await report()).toMatchObject({
      rowCount: 0, columnCount: 0, issues: [{ code: 'empty_file', severity: 'error' }],
    });
    expect(await blobs[0]!.text()).not.toContain('empty.csv');
    expect(JSON.parse(await blobs[0]!.text()).issues[0]).toEqual({ code: 'empty_file', severity: 'error' });
  });

  it('clears report URLs and availability on edits or an unsuccessful new operation', async () => {
    expect($('report-wrap').hidden).toBe(true);
    $('report-download').click();
    expect(blobs).toHaveLength(0);
    paste('a\n=1\n');
    await press('check');
    await report();
    $<HTMLTextAreaElement>('text').dispatchEvent(new Event('input'));
    expect(revoked).toEqual(['blob:test/1']);
    expect($('report-link').hasAttribute('href')).toBe(false);
    expect($('report-wrap').hidden).toBe(true);
    $('report-download').click();
    expect(blobs).toHaveLength(1);
    await press('check');
    await report();
    paste('a\n"broken\n');
    await press('check');
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2']);
    expect($('report-wrap').hidden).toBe(true);
  });

  it('rejects an unknown diagnostic code instead of exporting arbitrary metadata', async () => {
    load(async job => {
      const result = processJob(job);
      result.report.issues[0]!.code = 'private-future-code';
      result.report.countsByCode = { 'private-future-code': 1 };
      return result;
    });
    paste('a\n=1\n');
    await press('check');
    $('report-download').click();
    expect(blobs).toHaveLength(0);
    expect($('report-status').textContent).toContain('Unable to download');
  });

  it('omits messages and any future properties even if the worker includes arbitrary raw text', async () => {
    load(async job => {
      const result = processJob(job);
      result.report.issues[0]!.message = 'arbitrary-private-message';
      Object.assign(result.report, { filename: 'arbitrary-private-file' });
      Object.assign(result.report.issues[0]!, { raw: 'arbitrary-private-cell' });
      return result;
    });
    paste('a\n=1\n');
    await press('check');
    expect(await report()).toMatchObject({
      issues: [{ code: 'formula_risk', severity: 'warning', row: 2, line: 2, column: 1 }],
    });
    expect(await blobs[0]!.text()).not.toContain('arbitrary-private');
  });

  it('keeps the latest report when older worker work resolves late', async () => {
    let finish!: () => void;
    let pendingSignal!: AbortSignal;
    load(async (job, signal) => {
      if (job.options) {
        pendingSignal = signal;
        await new Promise<void>(resolve => { finish = resolve; });
      }
      return processJob(job);
    });
    paste('a\n=1\n');
    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('preview');
    expect($('report-wrap').hidden).toBe(true);
    await press('check');
    expect(pendingSignal.aborted).toBe(true);
    finish();
    await flush();
    await flush();
    expect(blobs).toHaveLength(0);
    expect(await report()).toMatchObject({ stage: 'input', issueCount: 1 });
  });
});

describe('explicit browser input selection', () => {
  beforeEach(() => load());

  function switchTo(value: 'text' | 'file'): void {
    const source = $<HTMLSelectElement>('source');
    source.value = value;
    source.dispatchEvent(new Event('change'));
  }

  it('uses the displayed source for checks, preview and both downloads', async () => {
    expect($('source-wrap').hidden).toBe(true);
    choose(new File(['id,name\n1,A\n'], 'private.csv'));
    expect($('source-wrap').hidden).toBe(false);
    paste('id\n=1\n');
    $('text').dispatchEvent(new Event('input'));
    await press('check');
    expect($('result-source').textContent).toBe('Input: selected file.');
    expect($('status').textContent).toContain('No issues found.');
    switchTo('text');
    expect($('result-source').textContent).toBe('');
    await press('check');
    expect($('status').textContent).toContain('1 issue found');
    expect($('result-source').textContent).toBe('Input: pasted text.');
    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('preview');
    expect($('status').textContent).toContain('Formula cells escaped: 1');
    await press('clean');
    expect(await blobs[0]?.text()).toBe("id\n'=1\n");
    $('report-download').click();
    expect(JSON.parse(await blobs[1]!.text())).toMatchObject({ stage: 'cleaned', columnCount: 1 });
    switchTo('file');
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2']);
    expect($('report-wrap').hidden).toBe(true);
    expect($('download').hasAttribute('href')).toBe(false);
    await press('check');
    expect($('status').textContent).toContain('2 columns');
    expect($<HTMLTextAreaElement>('text').value).toBe('id\n=1\n');
  });

  it('does not silently use a file for empty text and resets on file replacement or removal', async () => {
    choose(new File(['a\n1\n'], 'a.csv'));
    switchTo('text');
    await press('check');
    expect($('status').textContent).toBe('Paste CSV text or switch to Selected file.');
    expect($('report-wrap').hidden).toBe(true);
    paste('pasted\n=1\n');
    $('file').dispatchEvent(new Event('cancel'));
    expect($<HTMLSelectElement>('source').value).toBe('text');
    choose(new File(['b,c\n1,2\n'], 'b.csv'));
    expect($<HTMLSelectElement>('source').value).toBe('file');
    await press('check');
    expect($('status').textContent).toContain('2 columns');
    choose(undefined);
    expect($('source-wrap').hidden).toBe(true);
    await press('check');
    expect($('status').textContent).toContain('1 issue found');
  });

  it('drops a delayed read even after switching away and back', async () => {
    const slow = deferredFile('slow.csv', 'id\n1\n');
    choose(slow.file);
    await press('check');
    switchTo('text');
    switchTo('file');
    slow.resolve();
    await flush();
    expect($('status').textContent).toBe('');
    expect($('report-wrap').hidden).toBe(true);
  });
});

describe('cleaning impact by category', () => {
  beforeEach(() => load());
  const rows = () => Array.from(document.querySelectorAll('#impact-rows tr'),
    row => Array.from(row.children, cell => cell.textContent));

  it('surfaces a new duplicate even when the total issue count does not change', async () => {
    paste('id\nx\n x\n');
    $<HTMLInputElement>('trim').checked = true;
    for (const mode of ['preview', 'clean'] as const) {
      await press(mode);
      expect($('status').textContent).toContain('Issues before: 1. Issues after: 1.');
      expect($('impact').hidden).toBe(false);
      expect($('impact-caption').textContent).toContain(mode === 'preview' ? 'Proposed' : 'Cleaned copy');
      expect(rows()).toEqual([
        ['duplicate row', '0', '1', '+1'],
        ['cell whitespace', '1', '0', '-1'],
      ]);
    }
    $('report-download').click();
    expect(JSON.parse(await blobs[1]!.text())).not.toHaveProperty('beforeCounts');
    await press('check');
    expect(rows()).toEqual([]);
    expect($('impact').hidden).toBe(true);
  });

  it('compares full counts beyond the detail cap, including unchanged categories', async () => {
    paste('value\n' + '=x\n'.repeat(1002));
    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('preview');
    expect(rows()).toEqual([
      ['duplicate row', '1001', '1001', '0'],
      ['formula risk', '1002', '0', '-1002'],
    ]);
    $('text').dispatchEvent(new Event('input'));
    expect(rows()).toEqual([]);
    expect($('impact').hidden).toBe(true);
  });

  it('keeps the panel hidden for clean inputs and clears it on errors', async () => {
    $<HTMLInputElement>('trim').checked = true;
    paste('id\nx\n');
    await press('preview');
    expect($('impact').hidden).toBe(true);
    paste('id\n x\n');
    await press('preview');
    expect(rows()).toEqual([['cell whitespace', '1', '0', '-1']]);
    paste('id\n"open');
    await press('clean');
    expect(rows()).toEqual([]);
    expect($('impact').hidden).toBe(true);
  });
});

describe('category detail triage', () => {
  const lateIssue = (blank = false) =>
    'id,note\n' + (blank ? ',\n' : '') + '1,"multiline\nvalue"\n' +
    Array.from({ length: 1001 }, (_, i) => ' private-' + i + ',ok\n').join('') + 'late-value\n';
  function selectIssue(value: string) {
    $<HTMLSelectElement>('issue-filter').value = value;
    $('issue-filter').dispatchEvent(new Event('change'));
  }
  const detailsRows = () => Array.from(document.querySelectorAll('#issues tbody tr'));

  it('shows a late structural error after 1000 earlier warnings with stage-correct source line and bounded category details', async () => {
    load();
    paste(lateIssue());
    await press('check');
    expect($('filter-wrap').hidden).toBe(false);
    expect($('issues-caption').textContent).toContain('first 1000 of 1002 issues');
    expect(detailsRows()).toHaveLength(1000);
    expect(detailsRows().every(row => row.textContent?.includes('cell_whitespace'))).toBe(true);
    expect($('issue-filter').textContent).toContain('ragged row (1)');
    expect($('issue-filter').textContent).toContain('cell whitespace (1001)');
    selectIssue('ragged_row');
    expect($('issues-caption').textContent).toBe('Issues: 1 ragged row issue');
    expect(detailsRows()).toHaveLength(1);
    expect(Array.from(detailsRows()[0]!.querySelectorAll('td')).map(cell => cell.textContent)).toEqual([
      '1004 (line 1005)', '—', 'error', 'ragged_row', 'Field count differs from header.',
    ]);
    selectIssue('cell_whitespace');
    expect($('issues-caption').textContent).toContain('first 100 of 1001 cell whitespace issues');
    expect(detailsRows()).toHaveLength(100);
    expect(detailsRows()[0]?.querySelector('td')?.textContent).toBe('3 (line 4)');
    expect(detailsRows()[99]?.querySelector('td')?.textContent).toBe('102 (line 103)');
    expect($('totals').textContent).toContain('ragged row 1');
    expect($('totals').textContent).toContain('cell whitespace 1001');
    selectIssue('all');
    expect(detailsRows()).toHaveLength(1000);
    expect($('issues-caption').textContent).toContain('first 1000 of 1002 issues');
    expect(blobs).toHaveLength(0);
  });

  it('filters the proposed/cleaned stage with no rerun, download changes or alteration of the overall JSON report', async () => {
    let processed = 0;
    load(async job => { processed++; return processJob(job); });
    paste(lateIssue(true));
    $<HTMLInputElement>('drop-blank-rows').checked = true;
    await press('preview');
    expect(processed).toBe(1);
    selectIssue('ragged_row');
    expect(detailsRows()[0]?.querySelector('td')?.textContent).toBe('1004 (line 1005)');
    expect($('issues-caption').textContent).toContain('proposed changes');
    expect(processed).toBe(1);
    expect(blobs).toHaveLength(0);

    await press('clean');
    expect(processed).toBe(2);
    expect($<HTMLSelectElement>('issue-filter').value).toBe('all');
    $('report-download').click();
    expect(blobs).toHaveLength(2);
    const csvHref = $('download').getAttribute('href');
    const reportHref = $('report-link').getAttribute('href');
    const report = JSON.parse(await blobs[1]!.text());
    expect(report.stage).toBe('cleaned');
    expect(report.countsByCode).toEqual({ cell_whitespace: 1001, ragged_row: 1 });
    expect(report.issues).toHaveLength(1000);
    expect(report.issues.every((issue: { code: string }) => issue.code === 'cell_whitespace')).toBe(true);
    expect(await blobs[1]!.text()).not.toContain('private-');
    expect(await blobs[1]!.text()).not.toContain('late-value');
    selectIssue('ragged_row');
    expect(detailsRows()[0]?.querySelector('td')?.textContent).toBe('1004 (line 1005)');
    expect($('issues-caption').textContent).toContain('cleaned copy');
    expect(processed).toBe(2);
    expect($('download').getAttribute('href')).toBe(csvHref);
    expect($('report-link').getAttribute('href')).toBe(reportHref);
    expect(blobs).toHaveLength(2);
    expect(revoked).toEqual([]);
    $('report-download').click();
    expect(JSON.parse(await blobs[2]!.text())).toEqual(report);
  });

  it('clears the category view on source, options, invalid input and zero issues', async () => {
    load();
    paste(lateIssue());
    await press('check');
    selectIssue('ragged_row');
    $<HTMLInputElement>('trim').dispatchEvent(new Event('change'));
    expect($('filter-wrap').hidden).toBe(true);
    expect($<HTMLSelectElement>('issue-filter').options).toHaveLength(0);
    expect(detailsRows()).toHaveLength(0);
    await press('check');
    expect($<HTMLSelectElement>('issue-filter').value).toBe('all');
    const fileInput = $<HTMLInputElement>('file');
    Object.defineProperty(fileInput, 'files', { value: [new File(['id\nvalid\n'], 'fixture.csv')], configurable: true });
    fileInput.dispatchEvent(new Event('change'));
    expect($('filter-wrap').hidden).toBe(true);
    expect(detailsRows()).toHaveLength(0);
    await press('check');
    expect($('filter-wrap').hidden).toBe(true);
    expect($('status').textContent).toContain('No issues found');
    Object.defineProperty(fileInput, 'files', { value: [new File(['id\n"broken\n'], 'broken.csv')], configurable: true });
    fileInput.dispatchEvent(new Event('change'));
    await press('check');
    expect($('filter-wrap').hidden).toBe(true);
    expect($<HTMLSelectElement>('issue-filter').options).toHaveLength(0);
    expect(detailsRows()).toHaveLength(0);
  });

  it('a cancelled older worker cannot repopulate a newer clean category view', async () => {
    let finish!: () => void;
    let signal!: AbortSignal;
    load(async (job, currentSignal) => {
      if (job.text.includes('late-value')) {
        signal = currentSignal;
        await new Promise<void>(resolve => { finish = resolve; });
      }
      return processJob(job);
    });
    paste(lateIssue());
    await press('check');
    expect($('filter-wrap').hidden).toBe(true);
    paste('id\nclean\n');
    await press('check');
    expect(signal.aborted).toBe(true);
    finish();
    await flush();
    await flush();
    expect($('filter-wrap').hidden).toBe(true);
    expect(detailsRows()).toHaveLength(0);
    expect($('status').textContent).toContain('No issues found.');
  });
});

describe('drag-and-drop CSV upload', () => {
  beforeEach(() => load());

  type DragInit = {
    files?: File[];
    types?: string[];
    items?: Array<{ kind?: string; webkitGetAsEntry?: () => { isDirectory?: boolean } | null }>;
    relatedTarget?: Node | null;
  };

  function dragEvent(type: string, init: DragInit = {}): Event {
    const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
      dataTransfer?: {
        files: File[];
        types: string[];
        items?: DragInit['items'];
        dropEffect: string;
      };
      relatedTarget?: Node | null;
    };
    if (init.files !== undefined || init.types !== undefined || init.items !== undefined) {
      const files = init.files ?? [];
      event.dataTransfer = {
        files,
        types: init.types ?? ['Files'],
        ...(init.items !== undefined ? { items: init.items } : {}),
        dropEffect: '',
      };
    }
    if (init.relatedTarget !== undefined) {
      event.relatedTarget = init.relatedTarget;
    }
    return event;
  }

  it('highlights the drop zone only for file drags and clears when leaving the zone or window', () => {
    const zone = $('drop-zone');

    // Plain-text drags do not hijack or highlight the drop zone.
    const textDrag = dragEvent('dragover', { types: ['text/plain'] });
    zone.dispatchEvent(textDrag);
    expect(textDrag.defaultPrevented).toBe(false);
    expect(zone.classList.contains('drop-active')).toBe(false);

    const over = dragEvent('dragover', { files: [] });
    zone.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(zone.classList.contains('drop-active')).toBe(true);

    // Moving to a child node inside the drop zone keeps the highlight.
    zone.dispatchEvent(dragEvent('dragleave', { relatedTarget: $('file') }));
    expect(zone.classList.contains('drop-active')).toBe(true);

    // Leaving the drop zone (or browser window with relatedTarget=null) removes the highlight.
    zone.dispatchEvent(dragEvent('dragleave', { relatedTarget: null }));
    expect(zone.classList.contains('drop-active')).toBe(false);
  });

  it('prevents accidental browser navigation when dropping files outside the drop zone while keeping text drops intact', () => {
    const outsideOver = dragEvent('dragover', { files: [] });
    $('text').dispatchEvent(outsideOver);
    expect(outsideOver.defaultPrevented).toBe(true);

    const outsideDrop = dragEvent('drop', { files: [new File(['a\n'], 'a.csv')] });
    $('text').dispatchEvent(outsideDrop);
    expect(outsideDrop.defaultPrevented).toBe(true);
    expect($('source-wrap').hidden).toBe(true);

    const textDrop = dragEvent('drop', { types: ['text/plain'] });
    $('text').dispatchEvent(textDrop);
    expect(textDrop.defaultPrevented).toBe(false);
  });

  it('checks a dropped CSV file safely, resets source, revokes downloads on clear, and restores focus', async () => {
    const zone = $('drop-zone');
    const dropped = new File(['id,cmd\n1,=calc\n'], '<img src=x onerror=alert(1)>.csv', { type: 'text/csv' });
    const drop = dragEvent('drop', { files: [dropped] });
    zone.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    expect($('drop-status').textContent).toBe('Dropped file ready: <img src=x onerror=alert(1)>.csv');
    expect($('drop-status').querySelector('img')).toBeNull();
    expect($('source-wrap').hidden).toBe(false);
    expect($('clear-file').hidden).toBe(false);

    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('clean');
    expect($('result-source').textContent).toBe('Input: selected file.');
    expect($('status').textContent).toContain('Formula cells escaped: 1.');
    $('report-download').click();
    expect(await blobs[1]!.text()).not.toContain('onerror');

    // Switching to empty pasted text never falls back to the dropped file.
    const source = $<HTMLSelectElement>('source');
    source.value = 'text';
    source.dispatchEvent(new Event('change'));
    await press('check');
    expect($('status').textContent).toBe('Paste CSV text or switch to Selected file.');

    // Dropping a new file while on Pasted text switches back to Selected file.
    zone.dispatchEvent(dragEvent('drop', { files: [new File(['id\n1\n'], '')] }));
    expect(source.value).toBe('file');
    expect($('drop-status').textContent).toBe('Dropped file ready.');

    // Clearing revokes earlier downloads, restores focus to #file when focused, and falls back to pasted text.
    const clearBtn = $<HTMLButtonElement>('clear-file');
    clearBtn.focus();
    clearBtn.click();
    expect(document.activeElement).toBe($('file'));
    expect($('drop-status').textContent).toBe('');
    expect($('source-wrap').hidden).toBe(true);
    expect(clearBtn.hidden).toBe(true);
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2']);
    paste('id\n1\n');
    await press('check');
    expect($('result-source').textContent).toBe('Input: pasted text.');
    expect($('status').textContent).toBe('1 data row, 1 column. No issues found.');
  });

  it('switches cleanly between a dropped file and a file chosen via the file input', async () => {
    const zone = $('drop-zone');
    zone.dispatchEvent(dragEvent('drop', { files: [new File(['a\n=1\n'], 'dropped.csv')] }));
    choose(new File(['a,b\n1,2\n'], 'picked.csv'));
    expect($('drop-status').textContent).toBe('');
    await press('check');
    expect($('status').textContent).toBe('1 data row, 2 columns. No issues found.');
  });

  it('rejects folders and multiple files, and ignores empty or non-file drops', () => {
    const zone = $('drop-zone');
    zone.dispatchEvent(dragEvent('drop', { types: ['text/plain'] }));
    zone.dispatchEvent(dragEvent('drop', { files: [] }));
    expect($('source-wrap').hidden).toBe(true);

    zone.dispatchEvent(
      dragEvent('drop', {
        files: [new File([''], 'folder')],
        items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }],
      }),
    );
    expect($('status').className).toBe('error');
    expect($('status').textContent).toBe('Drop a CSV file, not a folder.');
    expect($('source-wrap').hidden).toBe(true);

    zone.dispatchEvent(dragEvent('drop', { files: [new File(['a\n'], 'a.csv'), new File(['b\n'], 'b.csv')] }));
    expect($('status').className).toBe('error');
    expect($('status').textContent).toBe('Drop one CSV file at a time.');
    expect($('source-wrap').hidden).toBe(true);
  });
});

describe('allow signed numbers in browser demo', () => {
  beforeEach(() => load());

  it('reduces false positives on plain numeric cells while still flagging and escaping formulas', async () => {
    paste("amount,expr\n-12.34,-1+cmd|'/C calc'!A0\n+5.5,ok\n");
    await press('check');
    expect($('status').textContent).toBe('2 data rows, 2 columns. 3 issues found.');

    const box = $<HTMLInputElement>('allow-signed-numbers');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect($('status').textContent).toBe('');

    await press('check');
    expect($('status').textContent).toBe('2 data rows, 2 columns. 1 issue found.');

    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('clean');
    expect($('status').textContent).toContain('Formula cells escaped: 1. Issues before: 1. Issues after: 0.');
    expect(await blobs[0]?.text()).toBe("amount,expr\n-12.34,'-1+cmd|'/C calc'!A0\n+5.5,ok\n");

    // Toggling the option invalidates the cleaned download.
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(revoked).toEqual(['blob:test/1']);
    expect($('download-wrap').hidden).toBe(true);
  });

  it('still requires a cleaning transform, supports preview and helpers, and handles mid-flight toggles cleanly', async () => {
    expect(checkText('a\n-12.34\n', ',', { allowSignedNumbers: true }).report.issueCount).toBe(0);
    expect(
      cleanText("a,b\n-12.34,-1+cmd|'/C calc'!A0\n", ',', {
        escapeFormulas: true,
        trimWhitespace: false,
        dropBlankRows: false,
        allowSignedNumbers: true,
      }).text,
    ).toBe("a,b\n-12.34,'-1+cmd|'/C calc'!A0\n");

    paste("amount,expr\n-12.34,-1+cmd|'/C calc'!A0\n");
    const box = $<HTMLInputElement>('allow-signed-numbers');
    box.checked = true;
    await press('preview');
    expect($('status').className).toBe('error');
    expect($('status').textContent).toBe('Choose at least one change for the cleaned copy.');

    $<HTMLInputElement>('escape-formulas').checked = true;
    await press('preview');
    expect($('status').textContent).toContain('Formula cells escaped: 1. Issues before: 1. Issues after: 0.');
    expect(Array.from(document.querySelectorAll('#impact-rows tr'), (r) => Array.from(r.children, (c) => c.textContent))).toEqual([
      ['formula risk', '1', '0', '-1'],
    ]);

    // Mid-flight toggle via change event cancels pending result; silent mutation without event keeps snapshot.
    const slow1 = deferredFile('slow1.csv', 'amount\n-12.34\n');
    choose(slow1.file);
    box.checked = true;
    await press('check');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    slow1.resolve();
    await flush();
    await flush();
    expect($('status').textContent).toBe('');

    const slow2 = deferredFile('slow2.csv', 'amount\n-12.34\n');
    choose(slow2.file);
    box.checked = true;
    await press('check');
    box.checked = false; // mutated without event: snapshot from start of run must win
    slow2.resolve();
    await flush();
    await flush();
    expect($('status').textContent).toBe('1 data row, 1 column. No issues found.');
  });
});

