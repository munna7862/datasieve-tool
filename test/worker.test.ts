import { describe, expect, it, vi } from 'vitest';
import { createBackgroundProcessor, runWorkerJob, type WorkerLike } from '../demo/worker.js';
import type { Job } from '../demo/app.js';
import { InputError } from '../src/input.js';

function fakeWorker() {
  const posted: unknown[] = [];
  let terminateCount = 0;
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage: (msg) => {
      posted.push(msg);
    },
    terminate: () => {
      terminateCount++;
    },
  };
  return {
    worker,
    posted,
    get terminated() {
      return terminateCount > 0;
    },
    get terminateCount() {
      return terminateCount;
    },
    send(data: unknown) {
      worker.onmessage?.({ data } as MessageEvent);
    },
    fail() {
      worker.onerror?.({} as ErrorEvent);
    },
    messageError() {
      worker.onmessageerror?.({} as MessageEvent);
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
    expect(fake.terminateCount).toBe(1);
  });

  it('rejects with InputError when the worker returns an error or malformed reply', async () => {
    const fake = fakeWorker();
    const process = createBackgroundProcessor(() => fake.worker);
    const pending = process(sampleJob, new AbortController().signal);
    fake.send({ ready: true });
    fake.send({ error: 'Unterminated quoted field (line 2, column 1)' });
    await expect(pending).rejects.toThrow(new InputError('Unterminated quoted field (line 2, column 1)'));
    expect(fake.terminateCount).toBe(1);

    for (const bad of [null, undefined, {}, { result: undefined }]) {
      const f = fakeWorker();
      const p = createBackgroundProcessor(() => f.worker)(sampleJob, new AbortController().signal);
      f.send({ ready: true });
      f.send(bad);
      await expect(p).rejects.toThrow(/CSV processing failed/);
      expect(f.terminateCount).toBe(1);
    }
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
    expect(fake.terminateCount).toBe(1);
  });

  it('rejects once if the worker errors, emits messageerror, or postMessage throws', async () => {
    const fake1 = fakeWorker();
    const pending1 = createBackgroundProcessor(() => fake1.worker)(sampleJob, new AbortController().signal);
    fake1.send({ ready: true });
    fake1.fail();
    await expect(pending1).rejects.toThrow(/CSV processing failed/);
    expect(fake1.terminateCount).toBe(1);

    const fakeMsgErr = fakeWorker();
    const pendingMsgErr = createBackgroundProcessor(() => fakeMsgErr.worker)(sampleJob, new AbortController().signal);
    fakeMsgErr.send({ ready: true });
    fakeMsgErr.messageError();
    await expect(pendingMsgErr).rejects.toThrow(/CSV processing failed/);
    expect(fakeMsgErr.terminateCount).toBe(1);

    const fake2 = fakeWorker();
    fake2.worker.postMessage = () => {
      throw new Error('clone failed');
    };
    const pending2 = createBackgroundProcessor(() => fake2.worker)(sampleJob, new AbortController().signal);
    fake2.send({ ready: true });
    await expect(pending2).rejects.toThrow(/CSV processing failed/);
    expect(fake2.terminateCount).toBe(1);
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
    expect(fake.terminateCount).toBe(1);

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
