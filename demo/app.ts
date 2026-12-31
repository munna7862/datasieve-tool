import { CsvParseError, parseCsv } from '../src/csv/parse.js';
import type { ParsedCsv } from '../src/csv/parse.js';
import { writeCsv } from '../src/csv/write.js';
import { analyze, analyzeWithSamples, ISSUE_CODES, CATEGORY_SAMPLE_LIMIT } from '../src/checks/index.js';
import type { AnalyzeOptions, Issue, IssueCode, Report } from '../src/checks/index.js';
import { sanitize } from '../src/sanitize.js';
import type { SanitizeCounts, SanitizeOptions } from '../src/sanitize.js';
import { InputError, MAX_INPUT_BYTES, decodeUtf8 } from '../src/input.js';
import type { Delimiter, LineEnding } from '../src/types.js';

export type CheckResult = { parsed: ParsedCsv; report: Report };
export type CleanResult = {
  text: string;
  counts: SanitizeCounts;
  before: Report;
  after: CheckResult;
  inputLineEnding: ParsedCsv['lineEnding'];
  lineEnding: LineEnding;
};

/** Parse and analyze CSV text. Throws CsvParseError on malformed input. */
export function checkText(text: string, delimiter: Delimiter, options: AnalyzeOptions = {}): CheckResult {
  const parsed = parseCsv(text, { delimiter });
  return { parsed, report: analyze(parsed, options) };
}

function checkTextWithSamples(text: string, delimiter: Delimiter, options: AnalyzeOptions = {}) {
  const parsed = parseCsv(text, { delimiter });
  return { parsed, ...analyzeWithSamples(parsed, options) };
}

/** Produce a cleaned copy, preserving delimiter, BOM and a uniform line ending (else LF). */
export function cleanText(text: string, delimiter: Delimiter, options: SanitizeOptions): CleanResult {
  return cleanWith(text, delimiter, options, checkText);
}

function cleanWith<T extends CheckResult>(
  text: string, delimiter: Delimiter, options: SanitizeOptions,
  checkAfter: (text: string, delimiter: Delimiter, analyzeOptions?: AnalyzeOptions) => T,
): Omit<CleanResult, 'after'> & { after: T } {
  const analyzeOptions: AnalyzeOptions = options.allowSignedNumbers ? { allowSignedNumbers: true } : {};
  let parsed: ParsedCsv | undefined = parseCsv(text, { delimiter });
  const inputLineEnding = parsed.lineEnding;
  const hadBom = parsed.hadBom;
  const before = analyze(parsed, analyzeOptions);
  const { rows, counts } = sanitize(parsed.rows, options);
  parsed = undefined;
  const lineEnding: LineEnding = inputLineEnding === 'CRLF' ? 'CRLF' : 'LF';
  const out = writeCsv(rows, { delimiter, lineEnding, bom: hadBom });
  return { text: out, counts, before, after: checkAfter(out, delimiter, analyzeOptions), inputLineEnding, lineEnding };
}

export type Job = {
  text: string;
  delimiter: Delimiter;
  allowSignedNumbers?: boolean;
  options?: Omit<SanitizeOptions, 'allowSignedNumbers'>;
  preview: boolean;
};

// Send only bounded diagnostics and counts back, plus output on explicit export.
export function processJob({ text, delimiter, allowSignedNumbers, options, preview }: Job) {
  const analyzeOptions: AnalyzeOptions = allowSignedNumbers ? { allowSignedNumbers: true } : {};
  const sanitizeOptions: SanitizeOptions | undefined = options
    ? { ...options, allowSignedNumbers: Boolean(allowSignedNumbers) }
    : undefined;
  const cleaned = sanitizeOptions && cleanWith(text, delimiter, sanitizeOptions, checkTextWithSamples);
  const { parsed, report, samples } = cleaned?.after ?? checkTextWithSamples(text, delimiter, analyzeOptions);
  const lineOf = (issue: Issue) => issue.row === undefined ? undefined : parsed.rowLines[issue.row - 1];
  const categoryDetails: Partial<Record<IssueCode, { issue: Issue; line: number | undefined }[]>> = {};
  for (const code of ISSUE_CODES) {
    const sample = samples[code];
    if (sample) categoryDetails[code] = sample.map(issue => ({ issue, line: lineOf(issue) }));
  }
  return {
    report,
    lines: report.issues.map(lineOf),
    categoryDetails,
    counts: cleaned?.counts,
    before: cleaned?.before.issueCount,
    beforeCounts: cleaned?.before.countsByCode,
    inputLineEnding: cleaned?.inputLineEnding,
    lineEnding: cleaned?.lineEnding,
    output: preview ? undefined : cleaned?.text,
  };
}

export type ProcessResult = ReturnType<typeof processJob>;
type Result = ProcessResult;
type ReportStage = 'input' | 'proposed' | 'cleaned';
type ReportSnapshot = { stage: ReportStage; report: Report; lines: Result['lines'] };

// Keep this export schema intentionally separate from the worker result. Do not
// export arbitrary messages, text, paths, titles or cleaned CSV output.
const REPORT_DETAIL_LIMIT = 1000;
const issueCodes: ReadonlySet<string> = new Set(ISSUE_CODES);

function reportInteger(value: number, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid diagnostic count or coordinate.');
  return value;
}

function diagnosticReport({ stage, report, lines }: ReportSnapshot) {
  const countsByCode: Record<string, number> = {};
  for (const code of Object.keys(report.countsByCode)) {
    if (!issueCodes.has(code)) throw new Error('Unsupported diagnostic code.');
    countsByCode[code] = reportInteger(report.countsByCode[code]!);
  }
  const issueCount = reportInteger(report.issueCount);
  if (Object.values(countsByCode).reduce((a, b) => a + b, 0) !== issueCount) {
    throw new Error('Inconsistent diagnostic counts.');
  }
  const issues = report.issues.slice(0, REPORT_DETAIL_LIMIT).map((issue, index) => {
    if (!issueCodes.has(issue.code) || (issue.severity !== 'error' && issue.severity !== 'warning')) {
      throw new Error('Unsupported diagnostic entry.');
    }
    const line = lines[index];
    return {
      code: issue.code,
      severity: issue.severity,
      ...(issue.row !== undefined ? { row: reportInteger(issue.row, 1) } : {}),
      ...(line !== undefined ? { line: reportInteger(line, 1) } : {}),
      ...(issue.column !== undefined ? { column: reportInteger(issue.column, 1) } : {}),
    };
  });
  if (issues.length > issueCount) throw new Error('Inconsistent diagnostic details.');
  return {
    version: 1,
    stage,
    rowCount: reportInteger(report.rowCount),
    columnCount: reportInteger(report.columnCount),
    issueCount,
    countsByCode,
    truncated: issues.length < issueCount,
    issues,
  };
}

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
  const dropZone = el<HTMLElement>(doc, 'drop-zone');
  const fileInput = el<HTMLInputElement>(doc, 'file');
  const dropStatus = el<HTMLParagraphElement>(doc, 'drop-status');
  const clearFileButton = el<HTMLButtonElement>(doc, 'clear-file');
  const textArea = el<HTMLTextAreaElement>(doc, 'text');
  const source = el<HTMLSelectElement>(doc, 'source');
  const sourceWrap = el<HTMLElement>(doc, 'source-wrap');
  const resultSource = el<HTMLElement>(doc, 'result-source');
  const delimiterSelect = el<HTMLSelectElement>(doc, 'delimiter');
  const status = el<HTMLParagraphElement>(doc, 'status');
  const table = el<HTMLTableElement>(doc, 'issues');
  const impactPanel = el(doc, 'impact');
  const impactRows = el(doc, 'impact-rows');
  const caption = el<HTMLTableCaptionElement>(doc, 'issues-caption');
  const filter = el<HTMLSelectElement>(doc, 'issue-filter');
  const filterWrap = el(doc, 'filter-wrap');
  el(doc, 'filter-note').textContent = `The overall view lists the first 1,000 issues. A category lists its first ${CATEGORY_SAMPLE_LIMIT} even if they occur later. JSON download is always the overall report.`;
  const downloadWrap = el<HTMLParagraphElement>(doc, 'download-wrap');
  const download = el<HTMLAnchorElement>(doc, 'download');
  const reportWrap = el<HTMLElement>(doc, 'report-wrap');
  const reportButton = el<HTMLButtonElement>(doc, 'report-download');
  const reportLink = el<HTMLAnchorElement>(doc, 'report-link');
  const reportStage = el<HTMLParagraphElement>(doc, 'report-stage');
  const reportStatus = el<HTMLParagraphElement>(doc, 'report-status');
  const allowSignedBox = el<HTMLInputElement>(doc, 'allow-signed-numbers');
  const escapeBox = el<HTMLInputElement>(doc, 'escape-formulas');
  const trimBox = el<HTMLInputElement>(doc, 'trim');
  const dropBox = el<HTMLInputElement>(doc, 'drop-blank-rows');
  const tbody = table.tBodies[0] as HTMLTableSectionElement;
  let droppedFile: File | undefined;
  let lastUrl: string | undefined;
  let reportUrl: string | undefined;
  let reportSnapshot: ReportSnapshot | undefined;
  let issueView: (Pick<Result, 'report' | 'lines' | 'categoryDetails'> & { label: string }) | undefined;
  let generation = 0;
  let active: AbortController | undefined;

  function selectedFile(): File | undefined {
    return droppedFile ?? fileInput.files?.[0];
  }

  function syncFileControls(): void {
    const hasFile = Boolean(selectedFile());
    sourceWrap.hidden = !hasFile;
    clearFileButton.hidden = !hasFile;
    dropStatus.textContent = droppedFile
      ? droppedFile.name
        ? `Dropped file ready: ${droppedFile.name}`
        : 'Dropped file ready.'
      : '';
  }

  function snapshot(): Snapshot {
    const value = delimiterSelect.value;
    return {
      file: source.value === 'text' ? undefined : selectedFile(),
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

  function clearReportUrl(): void {
    reportLink.removeAttribute('href');
    if (reportUrl !== undefined) {
      revokeObjectUrl(reportUrl);
      reportUrl = undefined;
    }
  }

  function clearReport(): void {
    clearReportUrl();
    reportSnapshot = undefined;
    reportWrap.hidden = true;
    reportStage.textContent = '';
    reportStatus.textContent = '';
  }

  function showReport(result: Result, stage: ReportStage): void {
    // Keep only bounded diagnostics and coordinate metadata for the explicit action.
    reportSnapshot = { stage, report: result.report, lines: result.lines };
    reportStage.textContent = stage === 'input'
      ? 'Report: original input.'
      : stage === 'proposed'
        ? 'Report: proposed output (row and line coordinates refer to the proposed copy).'
        : 'Report: cleaned output (row and line coordinates refer to the cleaned copy).';
    reportWrap.hidden = false;
  }

  reportButton.addEventListener('click', () => {
    if (!reportSnapshot) return;
    clearReportUrl();
    reportStatus.textContent = '';
    try {
      const json = JSON.stringify(diagnosticReport(reportSnapshot), null, 2) + '\n';
      reportUrl = createObjectUrl(new Blob([json], { type: 'application/json;charset=utf-8' }));
      reportLink.href = reportUrl;
      reportLink.click();
    } catch {
      clearReportUrl();
      reportStatus.textContent = 'Unable to download the diagnostic report for this result.';
    }
  });

  function clearImpact(): void {
    impactPanel.hidden = true;
    impactRows.replaceChildren();
  }

  function showImpact({ beforeCounts, report }: Result, preview: boolean): void {
    if (!beforeCounts) return;
    // Use full aggregate counts, never the capped diagnostic sample.
    for (const code of ISSUE_CODES) {
      const before = beforeCounts[code] ?? 0;
      const after = report.countsByCode[code] ?? 0;
      if (!before && !after) continue;
      const row = doc.createElement('tr');
      const label = doc.createElement('th');
      label.scope = 'row';
      label.textContent = code.replaceAll('_', ' ');
      row.append(label);
      const delta = after - before;
      for (const value of [before, after, delta > 0 ? '+' + delta : delta]) {
        const cell = doc.createElement('td');
        cell.textContent = String(value);
        row.append(cell);
      }
      impactRows.append(row);
    }
    el(doc, 'impact-caption').textContent = preview ? 'Proposed issue counts' : 'Cleaned copy issue counts';
    impactPanel.hidden = !impactRows.childElementCount;
  }

  function clearIssues(): void {
    issueView = undefined;
    filterWrap.hidden = true;
    filter.replaceChildren();
    table.hidden = true;
    el(doc, 'details').hidden = true;
    tbody.replaceChildren();
    caption.textContent = '';
    el(doc, 'totals').textContent = '';
  }

  /** Drop pending work and anything shown for an earlier input. */
  function invalidate(): void {
    generation += 1;
    active?.abort();
    clearDownload();
    clearReport();
    clearImpact();
    clearIssues();
    resultSource.textContent = '';
    status.className = '';
    status.textContent = '';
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

  function renderIssueDetails(): void {
    if (!issueView) return;
    const { report, lines, categoryDetails, label } = issueView;
    const selected = ISSUE_CODES.find(code => code === filter.value && (report.countsByCode[code] ?? 0) > 0);
    const entries = selected
      ? (categoryDetails[selected] ?? [])
      : report.issues.map((issue, index) => ({ issue, line: lines[index] }));
    const total = selected ? report.countsByCode[selected] ?? 0 : report.issueCount;
    const name = selected ? selected.replaceAll('_', ' ') + ' issue' : 'issue';
    const rows = doc.createDocumentFragment();
    for (const { issue, line } of entries) {
      const tr = doc.createElement('tr');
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
    caption.textContent = entries.length < total
      ? `${label}: first ${entries.length} of ${plural(total, name)}`
      : `${label}: ${plural(total, name)}`;
    table.hidden = entries.length === 0;
    el(doc, 'details').hidden = table.hidden;
  }

  function showIssues(result: Result, label: string): void {
    const { report, lines, categoryDetails } = result;
    issueView = { report, lines, categoryDetails, label };
    const all = doc.createElement('option');
    all.value = 'all';
    all.textContent = 'All issues (up to 1,000)';
    filter.replaceChildren(all);
    for (const code of ISSUE_CODES) {
      const count = report.countsByCode[code] ?? 0;
      if (!count) continue;
      const option = doc.createElement('option');
      option.value = code;
      option.textContent = `${code.replaceAll('_', ' ')} (${count})`;
      filter.append(option);
    }
    filter.value = 'all';
    filterWrap.hidden = report.issueCount === 0;
    const totals: string[] = [];
    for (const code of ISSUE_CODES) {
      const count = report.countsByCode[code] ?? 0;
      if (count > 0) totals.push(`${code.replaceAll('_', ' ')} ${count}`);
    }
    el(doc, 'totals').textContent = totals.join(' · ');
    renderIssueDetails();
  }

  // Filtering changes only the bounded in-memory view of the current result.
  filter.addEventListener('change', renderIssueDetails);

  function showError(error: unknown): void {
    clearIssues();
    clearDownload();
    clearReport();
    clearImpact();
    status.className = 'error';
    status.textContent =
      error instanceof CsvParseError || error instanceof InputError
        ? error.message
        : `Something went wrong: ${(error as Error).message}`;
  }

  async function run(mode: 'check' | 'preview' | 'clean'): Promise<void> {
    const snap = snapshot();
    const allowSignedNumbers = allowSignedBox.checked;
    const options = {
      escapeFormulas: escapeBox.checked,
      trimWhitespace: trimBox.checked,
      dropBlankRows: dropBox.checked,
    };
    invalidate();
    const mine = generation;
    active = new AbortController();
    resultSource.textContent = snap.file ? 'Input: selected file.' : snap.text ? 'Input: pasted text.' : '';
    status.textContent = 'Working…';
    if (!snap.file && !snap.text && source.value === 'text' && selectedFile()) {
      showError(new InputError('Paste CSV text or switch to Selected file.'));
      return;
    }
    if (mode !== 'check' && !Object.values(options).some(Boolean)) {
      showError(new InputError('Choose at least one change for the cleaned copy.'));
      return;
    }
    try {
      const text = await readInput(snap);
      if (mine !== generation) return;
      const result = await process({
        text, delimiter: snap.delimiter, preview: mode === 'preview',
        ...(allowSignedNumbers ? { allowSignedNumbers: true } : {}),
        ...(mode === 'check' ? {} : { options }),
      }, active.signal);
      if (mine !== generation) return;
      const { report, counts, output } = result;
      if (!counts) {
        status.textContent = `${plural(report.rowCount, 'data row')}, ${plural(report.columnCount, 'column')}. ${
          report.issueCount === 0 ? 'No issues found.' : `${plural(report.issueCount, 'issue')} found.`
        }`;
        showIssues(result, 'Issues');
        showReport(result, 'input');
        return;
      }
      showImpact(result, mode === 'preview');
      const changeSummary = `Blank rows removed: ${counts.blankRowsDropped}. Cells trimmed: ${counts.cellsTrimmed}. Formula cells escaped: ${counts.formulaCellsEscaped}.`;
      const impact = `Issues before: ${result.before}. Issues after: ${report.issueCount}.`;
      const lineEndingNote =
        result.inputLineEnding === 'mixed'
          ? ' Line endings were mixed; output uses LF.'
          : result.inputLineEnding === 'none'
            ? ' Input had no line endings; output uses LF.'
            : '';
      if (mode === 'preview') {
        status.textContent = `Preview only. ${changeSummary} ${impact}${lineEndingNote} Original unchanged.`;
        showIssues(result, 'Issues remaining after proposed changes');
        showReport(result, 'proposed');
        return;
      }
      if (output === undefined) throw new InputError('No cleaned copy available.');
      lastUrl = createObjectUrl(new Blob([output], { type: 'text/csv;charset=utf-8' }));
      download.href = lastUrl;
      downloadWrap.hidden = false;
      const cellChangedNote =
        counts.cellsTrimmed > 0 || counts.formulaCellsEscaped > 0
          ? ' Changed cells no longer hold their original values.'
          : '';
      status.textContent = `Cleaned copy ready. ${changeSummary} ${impact}${lineEndingNote}${cellChangedNote}`;
      showIssues(result, 'Issues left in the cleaned copy');
      showReport(result, 'cleaned');
    } catch (error) {
      if (mine === generation) showError(error);
    }
  }

  function fileChanged(): void {
    droppedFile = undefined;
    source.value = 'file';
    syncFileControls();
    invalidate();
  }
  function clearSelectedFile(): void {
    const refocus = doc.activeElement === clearFileButton;
    droppedFile = undefined;
    fileInput.value = '';
    source.value = 'file';
    syncFileControls();
    invalidate();
    if (refocus) fileInput.focus();
  }
  function hasFileDrag(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes('Files'));
  }
  function isDirectoryDrop(event: DragEvent): boolean {
    const items = event.dataTransfer?.items;
    if (!items) return false;
    for (const item of Array.from(items)) {
      const entry = (
        item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }
      ).webkitGetAsEntry?.();
      if (entry?.isDirectory) return true;
    }
    return false;
  }
  function onDragOver(event: DragEvent): void {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    dropZone.classList.add('drop-active');
  }
  function onDragLeave(event: DragEvent): void {
    if (!dropZone.contains(event.relatedTarget as Node | null)) {
      dropZone.classList.remove('drop-active');
    }
  }
  function onDrop(event: DragEvent): void {
    dropZone.classList.remove('drop-active');
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    if (isDirectoryDrop(event)) {
      invalidate();
      showError(new InputError('Drop a CSV file, not a folder.'));
      return;
    }
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    if (files.length > 1) {
      invalidate();
      showError(new InputError('Drop one CSV file at a time.'));
      return;
    }
    droppedFile = files[0];
    fileInput.value = '';
    source.value = 'file';
    syncFileControls();
    invalidate();
  }
  syncFileControls();
  doc.body.addEventListener('dragover', (event) => {
    if (!dropZone.contains(event.target as Node | null) && hasFileDrag(event)) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    }
  });
  doc.body.addEventListener('drop', (event) => {
    if (!dropZone.contains(event.target as Node | null) && hasFileDrag(event)) {
      event.preventDefault();
    }
  });
  dropZone.addEventListener('dragenter', onDragOver);
  dropZone.addEventListener('dragover', onDragOver);
  dropZone.addEventListener('dragleave', onDragLeave);
  dropZone.addEventListener('drop', onDrop);
  clearFileButton.addEventListener('click', clearSelectedFile);
  fileInput.addEventListener('input', fileChanged);
  fileInput.addEventListener('change', fileChanged);
  for (const control of [source, textArea, delimiterSelect, allowSignedBox, escapeBox, trimBox, dropBox]) {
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
