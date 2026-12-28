import { mount, processJob, type Job, type Processor } from './app.js';
import { CsvParseError } from '../src/csv/parse.js';
import { InputError } from '../src/input.js';

// Reuse the same local bundle as a module worker. No CDN or extra build step.
const background: Processor = (job, signal) => new Promise((resolve, reject) => {
  let worker: Worker;
  try {
    worker = new Worker(import.meta.url, { type: 'module' });
  } catch {
    resolve(processJob(job));
    return;
  }
  const stop = () => {
    worker.terminate();
    signal.removeEventListener('abort', cancel);
  };
  const cancel = () => {
    stop();
    reject(new DOMException('Cancelled', 'AbortError'));
  };
  signal.addEventListener('abort', cancel);
  worker.onmessage = ({ data }) => {
    stop();
    if (data.error) reject(new InputError(data.error));
    else resolve(data.result);
  };
  worker.onerror = worker.onmessageerror = () => {
    stop();
    reject(new InputError('CSV processing failed. Try a smaller file or reload the page.'));
  };
  worker.postMessage(job);
});

if (typeof document === 'undefined') {
  self.onmessage = ({ data }: MessageEvent<Job>) => {
    try {
      self.postMessage({ result: processJob(data) });
    } catch (error) {
      self.postMessage({ error: error instanceof CsvParseError ? error.message : 'Unable to process CSV.' });
    }
  };
} else {
  mount(document, undefined, undefined, background);
}
