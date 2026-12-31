import { constants } from 'node:fs';
import { open, realpath, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { InputError, MAX_INPUT_BYTES, decodeUtf8 } from '../input.js';

export { InputError, MAX_INPUT_BYTES, decodeUtf8 } from '../input.js';

function describe(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  switch (code) {
    case 'ENOENT':
      return 'file not found';
    case 'EACCES':
    case 'EPERM':
      return 'permission denied';
    case 'EISDIR':
      return 'is a directory';
    case 'EEXIST':
      return 'already exists; choose a new output file (DataSieve never overwrites)';
    default:
      return code ?? 'unexpected error';
  }
}

const READ_CHUNK_BYTES = 64 * 1024;

/**
 * Read a regular file as strict UTF-8 text within the size limit.
 *
 * Fast-fails when stat.size already exceeds MAX_INPUT_BYTES, and otherwise
 * reads in bounded chunks up to MAX_INPUT_BYTES + 1 bytes from one open handle
 * so small files don't allocate 10 MiB and growing files never load past the
 * limit. Pipes, devices and other non-regular files are refused (opened
 * non-blocking, so a FIFO cannot hang the read).
 */
export type ReadableHandle = {
  stat: () => Promise<{ isFile: () => boolean; isDirectory: () => boolean; size: number }>;
  read: (buffer: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>;
  close: () => Promise<void>;
};

export async function readInputHandle(handle: ReadableHandle, path: string): Promise<string> {
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new InputError(`Cannot read ${path}: ${stat.isDirectory() ? 'is a directory' : 'not a regular file'}`);
    }
    if (stat.size > MAX_INPUT_BYTES) {
      throw new InputError(`${path} is ${stat.size} bytes; the limit is ${MAX_INPUT_BYTES} bytes (10 MiB)`);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const chunkSize = Math.min(Math.max(stat.size + 1, 4096), READ_CHUNK_BYTES);
    while (total <= MAX_INPUT_BYTES) {
      const remaining = MAX_INPUT_BYTES + 1 - total;
      const buf = new Uint8Array(Math.min(chunkSize, remaining));
      const { bytesRead } = await handle.read(buf, 0, buf.byteLength, total);
      if (bytesRead === 0) break;
      chunks.push(bytesRead === buf.byteLength ? buf : buf.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > MAX_INPUT_BYTES) {
      throw new InputError(`${path} exceeds the limit of ${MAX_INPUT_BYTES} bytes (10 MiB)`);
    }
    let bytes: Uint8Array;
    if (chunks.length === 0) {
      bytes = new Uint8Array(0);
    } else if (chunks.length === 1) {
      bytes = chunks[0]!;
    } else {
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }
    return decodeUtf8(bytes, path);
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`Cannot read ${path}: ${describe(error)}`);
  } finally {
    await handle.close();
  }
}

export async function readInputFile(path: string): Promise<string> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw new InputError(`Cannot read ${path}: ${describe(error)}`);
  }
  return readInputHandle(handle, path);
}

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/** Write text to a new file. Fails if it exists or is the input file. */
export async function writeNewFile(path: string, text: string, inputPath: string): Promise<void> {
  if ((await canonical(path)) === (await canonical(inputPath))) {
    throw new InputError('The output file must be different from the input file');
  }
  try {
    await writeFile(path, text, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    throw new InputError(`Cannot write ${path}: ${describe(error)}`);
  }
}
