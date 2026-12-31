import { CsvParseError } from '../src/csv/parse.js';
import { InputError } from '../src/input.js';
import { processJob, type Job, type ProcessResult, type Processor } from './app.js';

export type WorkerLike = {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
  terminate: () => void;
};

export type WorkerReply = { result: ProcessResult } | { error: string };

/** Execute a job inside the worker and return a safe structured reply. */
export function runWorkerJob(
  job: Job,
  runJob: (job: Job) => ProcessResult = processJob,
): WorkerReply {
  try {
    return { result: runJob(job) };
  } catch (error) {
    return { error: error instanceof CsvParseError ? error.message : 'Unable to process CSV.' };
  }
}

/**
 * Create a Processor backed by a dedicated module worker with main-thread fallback.
 *
 * Handles abort signals before startup, during worker execution, and before a
 * deferred main-thread fallback runs; guards against synchronous postMessage
 * failures so the UI never hangs on "Working…".
 */
export function createBackgroundProcessor(
  createWorker: () => WorkerLike,
  runJob: (job: Job) => ProcessResult = processJob,
): Processor {
  return (job, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Cancelled', 'AbortError'));
        return;
      }
      const fallback = () => {
        Promise.resolve()
          .then(() => {
            if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
            return runJob(job);
          })
          .then(resolve, reject);
      };
      let worker: WorkerLike;
      try {
        worker = createWorker();
      } catch {
        fallback();
        return;
      }
      let settled = false;
      const stop = () => {
        worker.terminate();
        signal.removeEventListener('abort', cancel);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        stop();
        reject(error);
      };
      const cancel = () => fail(new DOMException('Cancelled', 'AbortError'));
      signal.addEventListener('abort', cancel);
      let started = false;
      worker.onmessage = ({ data }) => {
        if (settled) return;
        if (data && typeof data === 'object' && 'ready' in data && data.ready) {
          started = true;
          try {
            worker.postMessage(job);
          } catch {
            fail(new InputError('CSV processing failed. Try a smaller file or reload the page.'));
          }
          return;
        }
        if (data && typeof data === 'object' && typeof data.error === 'string' && data.error.length > 0) {
          fail(new InputError(data.error));
          return;
        }
        if (data && typeof data === 'object' && 'result' in data && data.result !== undefined) {
          settled = true;
          stop();
          resolve(data.result);
          return;
        }
        fail(new InputError('CSV processing failed. Try a smaller file or reload the page.'));
      };
      worker.onerror = worker.onmessageerror = () => {
        if (settled) return;
        if (!started && !signal.aborted) {
          settled = true;
          stop();
          fallback();
          return;
        }
        fail(new InputError('CSV processing failed. Try a smaller file or reload the page.'));
      };
    });
}
