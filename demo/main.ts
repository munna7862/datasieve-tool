import { mount, type Job } from './app.js';
import { createBackgroundProcessor, runWorkerJob } from './worker.js';

// Reuse the same local bundle as a module worker. No CDN or extra build step.
const background = createBackgroundProcessor(() => new Worker(import.meta.url, { type: 'module' }));

if (typeof document === 'undefined') {
  self.onmessage = ({ data }: MessageEvent<Job>) => {
    self.postMessage(runWorkerJob(data));
  };
  self.postMessage({ ready: true });
} else {
  mount(document, undefined, undefined, background);
}
