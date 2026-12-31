import { describe, expect, it, vi } from 'vitest';
import { createBackgroundProcessor, runWorkerJob, type WorkerLike } from '../demo/worker.js';
import type { Job } from '../demo/app.js';
import { InputError } from '../src/input.js';

function fakeWorker() {
  const posted: unknown[] = [];
  let terminated = false;
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage: (msg) => {
      posted.push(msg);
    },
    terminate: () => {
      terminated = true;
    },
  };
  return {
    worker,
    posted,
    get terminated() {
      return terminated;
    },
    send(data: unknown) {
      worker.onmessage?.({ data } as MessageEvent);
    },
    fail() {
      worker.onerror?.({} as ErrorEvent);
    },
  };
}

const sampleJob: Job = { text: 'id\n=1\n', delimiter: ',', preview: false };

describe('runWorkerJob', () => {
  it('returns the processed result for valid CSV', () => {
    const reply = runWorkerJob(sampleJob);
    expect('result' in reply && reply.result.report.countsByCode).toEqual({ formula_risk: 1 });
  });

  it('returns CsvParseError messages directly and masks unexpected errors', () => {
    expect(runWorkerJob({ text: 'a\n"open', delimiter: ',', preview: false })).toEqual({
      error: 'Unterminated quoted field (line 2, column 1)',
    });
    expect(
      runWorkerJob(sampleJob, () => {
        throw new Error('internal details');
      }),
    ).toEqual({ error: 'Unable to process CSV.' });
  });
});

describe('createBackgroundProcessor', () => {
  it('posts the job after ready and resolves with the worker result', async () => {
    const fake = fakeWorker();
    const process = createBackgroundProcessor(() => fake.worker);
    const pending = process(sampleJob, new AbortController().signal);
    fake.send({ ready: true });
    expect(fake.posted).toEqual([sampleJob]);
    fake.send(runWorkerJob(sampleJob));
    const result = await pending;
    expect(result.report.issueCount).toBe(1);
    expect(fake.terminated).toBe(true);
  });

  it('rejects with InputError when the worker returns an error reply', async () => {
    const fake = fakeWorker();
    const process = createBackgroundProcessor(() => fake.worker);
    const pending = process(sampleJob, new AbortController().signal);
    fake.send({ ready: true });
    fake.send({ error: 'Unterminated quoted field (line 2, column 1)' });
    await expect(pending).rejects.toThrow(new InputError('Unterminated quoted field (line 2, column 1)'));
    expect(fake.terminated).toBe(true);
  });

  it('falls back to main-thread processing when Worker creation or startup fails', async () => {
    const processOnThrow = createBackgroundProcessor(() => {
      throw new Error('no workers');
    });
    const res1 = await processOnThrow(sampleJob, new AbortController().signal);
    expect(res1.report.issueCount).toBe(1);

    const fake = fakeWorker();
    const processOnStartupError = createBackgroundProcessor(() => fake.worker);
    const pending = processOnStartupError(sampleJob, new AbortController().signal);
    fake.fail();
    const res2 = await pending;
    expect(res2.report.issueCount).toBe(1);
    expect(fake.terminated).toBe(true);
  });

  it('rejects with InputError if the worker errors after startup or postMessage throws', async () => {
    const fake1 = fakeWorker();
    const process1 = createBackgroundProcessor(() => fake1.worker);
    const pending1 = process1(sampleJob, new AbortController().signal);
    fake1.send({ ready: true });
    fake1.fail();
    await expect(pending1).rejects.toThrow(/CSV processing failed/);
    expect(fake1.terminated).toBe(true);

    const fake2 = fakeWorker();
    fake2.worker.postMessage = () => {
      throw new Error('clone failed');
    };
    const process2 = createBackgroundProcessor(() => fake2.worker);
    const pending2 = process2(sampleJob, new AbortController().signal);
    fake2.send({ ready: true });
    await expect(pending2).rejects.toThrow(/CSV processing failed/);
    expect(fake2.terminated).toBe(true);
  });

  it('cancels pre-aborted, in-flight, and deferred fallback work without running the job', async () => {
    const runJob = vi.fn(() => {
      throw new Error('should not run');
    });

    const preAborted = new AbortController();
    preAborted.abort();
    const processPre = createBackgroundProcessor(() => {
      throw new Error('should not construct');
    }, runJob);
    await expect(processPre(sampleJob, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' });

    const inFlight = new AbortController();
    const fake = fakeWorker();
    const processInFlight = createBackgroundProcessor(() => fake.worker, runJob);
    const pending = processInFlight(sampleJob, inFlight.signal);
    inFlight.abort();
    fake.send({ ready: true });
    fake.fail();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fake.terminated).toBe(true);

    const fallbackAbort = new AbortController();
    const processFallback = createBackgroundProcessor(() => {
      throw new Error('no workers');
    }, runJob);
    const pendingFallback = processFallback(sampleJob, fallbackAbort.signal);
    fallbackAbort.abort();
    await expect(pendingFallback).rejects.toMatchObject({ name: 'AbortError' });
    expect(runJob).not.toHaveBeenCalled();
  });
});
