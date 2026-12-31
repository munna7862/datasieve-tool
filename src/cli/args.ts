import { parseArgs } from 'node:util';
import type { Delimiter } from '../types.js';

/** Thrown for invalid command-line usage (exit code 2). */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export type OutputFormat = 'text' | 'json';

export type CheckCommand = {
  command: 'check';
  file: string;
  delimiter: Delimiter;
  format: OutputFormat;
  allowSignedNumbers: boolean;
};

export type CleanCommand = {
  command: 'clean';
  file: string;
  output: string;
  delimiter: Delimiter;
  format: OutputFormat;
  allowSignedNumbers: boolean;
  escapeFormulas: boolean;
  trimWhitespace: boolean;
  dropBlankRows: boolean;
};

export type CliCommand = CheckCommand | CleanCommand | { command: 'help' } | { command: 'version' };

export const USAGE = `Usage:
  datasieve check <file.csv> [--delimiter comma|semicolon|tab] [--format text|json]
                  [--allow-signed-numbers]
  datasieve clean <file.csv> --output <new.csv> [--escape-formulas] [--trim] [--drop-blank-rows]
                  [--delimiter comma|semicolon|tab] [--format text|json]
                  [--allow-signed-numbers]
  datasieve --help | --version

check   Report structural problems and formula-risk cells. Exit 0 if none, 1 if any.
clean   Write a transformed copy to a new file (never overwrites). Choose at least one
        transform. Exit 0 if no issues remain afterwards, 1 if some do.
--allow-signed-numbers  Do not flag or escape plain numeric cells like -12.34 or +5.
Exit 2  Invalid usage, unreadable or malformed input, or an output file that already exists.`;

const DELIMITER_NAMES: Record<string, Delimiter> = {
  ',': ',',
  comma: ',',
  ';': ';',
  semicolon: ';',
  tab: '\t',
  '\\t': '\t',
  '\t': '\t',
};

function toDelimiter(value: string | undefined): Delimiter {
  if (value === undefined) return ',';
  const delimiter = DELIMITER_NAMES[value.toLowerCase()];
  if (!delimiter) {
    throw new UsageError(`Unsupported --delimiter ${JSON.stringify(value)}; use comma, semicolon or tab`);
  }
  return delimiter;
}

function toFormat(value: string | undefined): OutputFormat {
  if (value === undefined) return 'text';
  const normalized = value.toLowerCase();
  if (normalized === 'text' || normalized === 'json') return normalized;
  throw new UsageError(`Unsupported --format ${JSON.stringify(value)}; use text or json`);
}

/** Parse CLI arguments (without the `node` and script entries). */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        delimiter: { type: 'string', short: 'd' },
        format: { type: 'string', short: 'f' },
        output: { type: 'string', short: 'o' },
        'allow-signed-numbers': { type: 'boolean' },
        'escape-formulas': { type: 'boolean' },
        trim: { type: 'boolean' },
        'drop-blank-rows': { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;

  if (values.help) return { command: 'help' };
  if (values.version) return { command: 'version' };

  const [command, file, ...extra] = positionals;
  if (command === undefined) {
    throw new UsageError('Missing command: use "check" or "clean"');
  }
  if (command !== 'check' && command !== 'clean') {
    throw new UsageError(`Unknown command ${JSON.stringify(command)}: use "check" or "clean"`);
  }
  if (file === undefined || file === '') {
    throw new UsageError(`Missing input file for "${command}"`);
  }
  if (extra.length > 0) {
    throw new UsageError(`Unexpected extra arguments: ${extra.join(' ')}`);
  }

  const delimiter = toDelimiter(values.delimiter);
  const format = toFormat(values.format);
  const allowSignedNumbers = values['allow-signed-numbers'] ?? false;
  const escapeFormulas = values['escape-formulas'] ?? false;
  const trimWhitespace = values.trim ?? false;
  const dropBlankRows = values['drop-blank-rows'] ?? false;

  if (command === 'check') {
    if (values.output !== undefined || escapeFormulas || trimWhitespace || dropBlankRows) {
      throw new UsageError('--output and transform flags only apply to "clean"');
    }
    return { command, file, delimiter, format, allowSignedNumbers };
  }

  if (values.output === undefined || values.output === '') {
    throw new UsageError('"clean" needs --output <new.csv>');
  }
  if (!escapeFormulas && !trimWhitespace && !dropBlankRows) {
    throw new UsageError('"clean" needs at least one of --escape-formulas, --trim, --drop-blank-rows');
  }
  return {
    command,
    file,
    output: values.output,
    delimiter,
    format,
    allowSignedNumbers,
    escapeFormulas,
    trimWhitespace,
    dropBlankRows,
  };
}
