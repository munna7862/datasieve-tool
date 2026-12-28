import { CsvParseError, parseCsv } from '../src/csv/parse.js';
import type { ParsedCsv } from '../src/csv/parse.js';
import { writeCsv } from '../src/csv/write.js';
import { analyze } from '../src/checks/index.js';
import type { Report } from '../src/checks/index.js';
import { sanitize } from '../src/sanitize.js';
import type { SanitizeOptions } from '../src/sanitize.js';
import { InputError, MAX_INPUT_BYTES, decodeUtf8 } from '../src/input.js';
import type { Delimiter, LineEnding } from '../src/types.js';

export type CheckResult = { parsed: ParsedCsv; report: Report };
export type CleanResult = {
  text: string;
  counts: Record<string, number>;
  before: Report;
  after: CheckResult;
  lineEnding: LineEnding;
};

/** Parse and analyze CSV text. Throws CsvParseError on malformed input. */
export function checkText(text: string, delimiter: Delimiter): CheckResult {
  const parsed = parseCsv(text, { delimiter });
  return { parsed, report: analyze(parsed) };
}

/** Produce a cleaned copy, preserving delimiter, BOM and a uniform line ending (else LF). */
export function cleanText(text: string, delimiter: Delimiter, options: SanitizeOptions): CleanResult {
  const parsed = parseCsv(text, { delimiter });
  const before = analyze(parsed);
  const { rows, counts } = sanitize(parsed.rows, options);
  const lineEnding: LineEnding = parsed.lineEnding === 'CRLF' ? 'CRLF' : 'LF';
  const out = writeCsv(rows, { delimiter, lineEnding, bom: parsed.hadBom });
  return { text: out, counts, before, after: checkText(out, delimiter), lineEnding };
}

export type Job = {
  text: string;
  delimiter: Delimiter;
  options?: SanitizeOptions;
  preview: boolean;
};

// Send only bounded diagnostics and counts back, plus output on explicit export.
export function processJob({ text, delimiter, options, preview }: Job) {
  const cleaned = options && cleanText(text, delimiter, options);
  const { parsed, report } = cleaned?.after ?? checkText(text, delimiter);
  return {
    report,
    lines: report.issues.map(issue => issue.row === undefined ? undefined : parsed.rowLines[issue.row - 1]),
    counts: cleaned?.counts,
    before: cleaned?.before.issueCount,
    output: preview ? undefined : cleaned?.text,
  };
}

type Result = ReturnType<typeof processJob>;
export type Processor = (job: Job, signal: AbortSignal) => Promise<Result>;

function el<T extends HTMLElement>(doc: Document, id: string): T {
  const found = doc.getElementById(id);
  if (!found) throw new Error(`Missing element #${id}`);
  return found as T;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

type Snapshot = { file: File | undefined; text: string; delimiter: Delimiter };

/**
 * Wire the demo page. All output uses textContent; nothing is sent anywhere.
 *
 * Every Check or Clean takes a snapshot of the input and options before it awaits anything, and
 * only the newest operation may render. Editing any input or option invalidates what is shown:
 * pending results are dropped and the previous download link is revoked.
 */
export function mount(
  doc: Document,
  createObjectUrl: (blob: Blob) => string = (b) => URL.createObjectURL(b),
  revokeObjectUrl: (url: string) => void = (u) => URL.revokeObjectURL(u),
  process: Processor = async job => processJob(job),
): void {
  const form = el<HTMLFormElement>(doc, 'check-form');
  const fileInput = el<HTMLInputElement>(doc, 'file');
  const textArea = el<HTMLTextAreaElement>(doc, 'text');
  const delimiterSelect = el<HTMLSelectElement>(doc, 'delimiter');
  const status = el<HTMLParagraphElement>(doc, 'status');
  const table = el<HTMLTableElement>(doc, 'issues');
  const caption = el<HTMLTableCaptionElement>(doc, 'issues-caption');
  const downloadWrap = el<HTMLParagraphElement>(doc, 'download-wrap');
  const download = el<HTMLAnchorElement>(doc, 'download');
  const escapeBox = el<HTMLInputElement>(doc, 'escape-formulas');
  const trimBox = el<HTMLInputElement>(doc, 'trim');
  const dropBox = el<HTMLInputElement>(doc, 'drop-blank-rows');
  const tbody = table.tBodies[0] as HTMLTableSectionElement;
  let lastUrl: string | undefined;
  let generation = 0;
  let active: AbortController | undefined;

  function snapshot(): Snapshot {
    const value = delimiterSelect.value;
    return {
      file: fileInput.files?.[0],
      text: textArea.value,
      delimiter: value === 'tab' ? '\t' : (value as Delimiter),
    };
  }

  function clearDownload(): void {
    downloadWrap.hidden = true;
    download.removeAttribute('href');
    if (lastUrl !== undefined) {
      revokeObjectUrl(lastUrl);
      lastUrl = undefined;
    }
  }

  /** Drop pending work and anything shown for an earlier input. */
  function invalidate(): void {
    generation += 1;
    active?.abort();
    clearDownload();
    table.hidden = true;
    el(doc, 'details').hidden = true;
    tbody.replaceChildren();
    status.className = '';
    status.textContent = '';
    el(doc, 'totals').textContent = '';
  }

  async function readInput(snap: Snapshot): Promise<string> {
    const { file, text } = snap;
    if (file) {
      if (file.size > MAX_INPUT_BYTES) {
        throw new InputError(`${file.name} is ${file.size} bytes; the limit is ${MAX_INPUT_BYTES} bytes (10 MiB)`);
      }
      return decodeUtf8(new Uint8Array(await file.arrayBuffer()), file.name);
    }
    if (text === '') {
      throw new InputError('Choose a file or paste some CSV text first.');
    }
    // UTF-8 never uses fewer bytes than UTF-16 code units, so this rejects oversized text before encoding it.
    if (text.length > MAX_INPUT_BYTES) {
      throw new InputError(`The pasted text is over the limit of ${MAX_INPUT_BYTES} bytes (10 MiB)`);
    }
    return decodeUtf8(new TextEncoder().encode(text), 'The pasted text');
  }

  function showIssues(result: Result, label: string): void {
    const { report, lines } = result;
    const rows = doc.createDocumentFragment();
    for (const [index, issue] of report.issues.entries()) {
      const tr = doc.createElement('tr');
      const line = lines[index];
      const cells = [
        issue.row === undefined ? '—' : line === undefined ? String(issue.row) : `${issue.row} (line ${line})`,
        issue.column === undefined ? '—' : String(issue.column),
        issue.severity,
        issue.code,
        issue.message,
      ];
      cells.forEach((value, i) => {
        const td = doc.createElement('td');
        td.textContent = value;
        if (i === 2) td.className = issue.severity;
        tr.append(td);
      });
      rows.append(tr);
    }
    tbody.replaceChildren(rows);
    caption.textContent = report.truncated
      ? `${label}: first ${report.issues.length} of ${report.issueCount} issues`
      : `${label}: ${plural(report.issueCount, 'issue')}`;
    table.hidden = report.issues.length === 0;
    el(doc, 'details').hidden = table.hidden;
    const totals = Object.entries(report.countsByCode)
      .filter(([, count]) => count > 0)
      .map(([code, count]) => code.replaceAll('_', ' ') + ' ' + count);
    el(doc, 'totals').textContent = totals.join(' · ');
  }

  function showError(error: unknown): void {
    table.hidden = true;
    el(doc, 'details').hidden = true;
    clearDownload();
    el(doc, 'totals').textContent = '';
    status.className = 'error';
    status.textContent =
      error instanceof CsvParseError || error instanceof InputError
        ? error.message
        : `Something went wrong: ${(error as Error).message}`;
  }

  async function run(mode: 'check' | 'preview' | 'clean'): Promise<void> {
    const snap = snapshot();
    const options = {
      escapeFormulas: escapeBox.checked,
      trimWhitespace: trimBox.checked,
      dropBlankRows: dropBox.checked,
    };
    invalidate();
    const mine = generation;
    active = new AbortController();
    status.textContent = 'Working…';
    if (mode !== 'check' && !Object.values(options).some(Boolean)) {
      showError(new InputError('Choose at least one change for the cleaned copy.'));
      return;
    }
    try {
      const text = await readInput(snap);
      if (mine !== generation) return;
      const result = await process({
        text, delimiter: snap.delimiter, preview: mode === 'preview',
        ...(mode === 'check' ? {} : { options }),
      }, active.signal);
      if (mine !== generation) return;
      const { report, counts, output } = result;
      if (!counts) {
        status.textContent = `${plural(report.rowCount, 'data row')}, ${plural(report.columnCount, 'column')}. ${
          report.issueCount === 0 ? 'No issues found.' : `${plural(report.issueCount, 'issue')} found.`
        }`;
        showIssues(result, 'Issues');
        return;
      }
      const impact = `Issues before: ${result.before}. Issues after: ${report.issueCount}.`;
      if (mode === 'preview') {
        status.textContent = `Preview only. Blank rows removed: ${counts.blankRowsDropped}. Cells trimmed: ${counts.cellsTrimmed}. Formula cells escaped: ${counts.formulaCellsEscaped}. ${impact} Original unchanged.`;
        showIssues(result, 'Issues remaining after proposed changes');
        return;
      }
      if (output === undefined) throw new InputError('No cleaned copy available.');
      lastUrl = createObjectUrl(new Blob([output], { type: 'text/csv;charset=utf-8' }));
      download.href = lastUrl;
      downloadWrap.hidden = false;
      const changes = Object.entries(counts).map(([name, n]) => `${name} ${n}`).join(', ');
      status.textContent = `Cleaned copy ready (${changes}). ${impact} Changed cells no longer hold their original values.`;
      showIssues(result, 'Issues left in the cleaned copy');
    } catch (error) {
      if (mine === generation) showError(error);
    }
  }

  for (const control of [fileInput, textArea, delimiterSelect, escapeBox, trimBox, dropBox]) {
    control.addEventListener('input', invalidate);
    control.addEventListener('change', invalidate);
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run('check');
  });
  for (const mode of ['preview', 'clean'] as const) {
    el<HTMLButtonElement>(doc, mode).addEventListener('click', () => void run(mode));
  }
}
