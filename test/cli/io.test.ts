import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InputError, MAX_INPUT_BYTES, decodeUtf8, readInputFile, readInputHandle, writeNewFile } from '../../src/cli/io.js';

const dir = mkdtempSync(join(tmpdir(), 'datasieve-io-'));

describe('decodeUtf8', () => {
  it('decodes UTF-8 and keeps a BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xa9]);
    expect(decodeUtf8(bytes, 'x')).toBe('\uFEFFaé');
  });

  it('rejects invalid UTF-8 instead of replacing it', () => {
    expect(() => decodeUtf8(new Uint8Array([0x61, 0xff, 0x62]), 'bad.csv')).toThrow(
      new InputError('bad.csv is not valid UTF-8 text'),
    );
  });

  it('rejects input over 10 MiB and accepts exactly 10 MiB', () => {
    expect(() => decodeUtf8(new Uint8Array(MAX_INPUT_BYTES + 1), 'big.csv')).toThrow(/limit is 10485760 bytes/);
    expect(decodeUtf8(new Uint8Array(MAX_INPUT_BYTES).fill(0x61), 'ok.csv')).toHaveLength(MAX_INPUT_BYTES);
  });
});

describe('readInputFile', () => {
  it('reads a file and an empty file', async () => {
    const path = join(dir, 'in.csv');
    writeFileSync(path, 'a,b\n');
    await expect(readInputFile(path)).resolves.toBe('a,b\n');
    const empty = join(dir, 'empty.csv');
    writeFileSync(empty, '');
    await expect(readInputFile(empty)).resolves.toBe('');
  });

  it('refuses a file over 10 MiB with its actual size without reading past the limit', async () => {
    const path = join(dir, 'big.csv');
    writeFileSync(path, '');
    truncateSync(path, MAX_INPUT_BYTES + 5);
    await expect(readInputFile(path)).rejects.toThrow(`${path} is ${MAX_INPUT_BYTES + 5} bytes; the limit is`);
  });

  it('accepts a file of exactly 10 MiB', async () => {
    const path = join(dir, 'limit.csv');
    writeFileSync(path, '');
    truncateSync(path, MAX_INPUT_BYTES);
    await expect(readInputFile(path)).resolves.toHaveLength(MAX_INPUT_BYTES);
  });

  it.skipIf(process.platform === 'win32')('refuses a named pipe instead of blocking on it', async () => {
    const fifo = join(dir, 'pipe.csv');
    execFileSync('mkfifo', [fifo]);
    await expect(readInputFile(fifo)).rejects.toThrow(/not a regular file/);
  });

  it.skipIf(process.platform === 'win32')('refuses a character device', async () => {
    await expect(readInputFile('/dev/null')).rejects.toThrow(/not a regular file/);
  });

  it('refuses non-regular file handles on all platforms', async () => {
    let closed = false;
    const device = {
      stat: async () => ({ isFile: () => false, isDirectory: () => false, size: 0 }),
      read: async () => ({ bytesRead: 0 }),
      close: async () => {
        closed = true;
      },
    };
    await expect(readInputHandle(device, 'device.csv')).rejects.toThrow(/not a regular file/);
    expect(closed).toBe(true);
  });

  it('explains a missing file, directory, and unreadable file', async () => {
    await expect(readInputFile(join(dir, 'nope.csv'))).rejects.toThrow(/file not found/);
    const sub = join(dir, 'folder');
    mkdirSync(sub);
    await expect(readInputFile(sub)).rejects.toThrow(/is a directory/);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const secret = join(dir, 'unreadable.csv');
      writeFileSync(secret, 'a\n');
      chmodSync(secret, 0o000);
      try {
        await expect(readInputFile(secret)).rejects.toThrow(/permission denied/);
      } finally {
        chmodSync(secret, 0o600);
      }
    }
  });

  it('refuses a file that grows past 10 MiB during read and closes the handle', async () => {
    let closed = false;
    const growing = {
      stat: async () => ({ isFile: () => true, isDirectory: () => false, size: 100 }),
      read: async (buf: Uint8Array) => {
        buf.fill(0x61);
        return { bytesRead: buf.byteLength };
      },
      close: async () => {
        closed = true;
      },
    };
    await expect(readInputHandle(growing, 'growing.csv')).rejects.toThrow(
      `growing.csv exceeds the limit of ${MAX_INPUT_BYTES} bytes (10 MiB)`,
    );
    expect(closed).toBe(true);
  });
});

describe('writeNewFile', () => {
  it('writes a new file', async () => {
    const input = join(dir, 'w-in.csv');
    writeFileSync(input, 'x');
    const out = join(dir, 'w-out.csv');
    await writeNewFile(out, 'a\n', input);
    expect(readFileSync(out, 'utf8')).toBe('a\n');
  });

  it('never overwrites an existing file', async () => {
    const input = join(dir, 'e-in.csv');
    const out = join(dir, 'e-out.csv');
    writeFileSync(input, 'x');
    writeFileSync(out, 'keep');
    await expect(writeNewFile(out, 'new', input)).rejects.toThrow(/already exists/);
    expect(readFileSync(out, 'utf8')).toBe('keep');
  });

  it('refuses to write over the input, even through another path', async () => {
    const input = join(dir, 's-in.csv');
    writeFileSync(input, 'x');
    await expect(writeNewFile(join(dir, '.', 's-in.csv'), 'new', input)).rejects.toThrow(/different from the input/);
    expect(readFileSync(input, 'utf8')).toBe('x');
  });

  it('reports a missing output folder', async () => {
    await expect(writeNewFile(join(dir, 'missing', 'o.csv'), 'a', join(dir, 'x.csv'))).rejects.toThrow(
      /file not found/,
    );
  });
});
