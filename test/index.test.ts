import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION, isFormulaRisk } from '../src/index.js';

describe('package entry', () => {
  it('exports the same version and valid publish metadata as package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      name: string;
      version: string;
      private?: boolean;
      bin: Record<string, string>;
      main: string;
      types: string;
      exports: Record<string, { types: string; import: string }>;
      files: string[];
    };
    expect(VERSION).toBe(pkg.version);
    expect(pkg.name).toBe('datasieve-tool');
    expect(pkg.private).not.toBe(true);
    expect(pkg.bin).toEqual({ 'datasieve-tool': 'dist/cli.js', datasieve: 'dist/cli.js' });
    expect(pkg.exports['.']).toEqual({ types: `./${pkg.types}`, import: `./${pkg.main}` });
    expect(pkg.files).toContain('dist');
  });

  it('exports isFormulaRisk with allowSignedNumbers support', () => {
    expect(isFormulaRisk('-12.34')).toBe(true);
    expect(isFormulaRisk('-12.34', { allowSignedNumbers: true })).toBe(false);
    expect(isFormulaRisk("-1+cmd|'/C calc'!A0", { allowSignedNumbers: true })).toBe(true);
  });
});
