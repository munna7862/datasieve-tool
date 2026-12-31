import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION, isFormulaRisk } from '../src/index.js';

describe('package entry', () => {
  it('exports the same version as package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });

  it('exports isFormulaRisk with allowSignedNumbers support', () => {
    expect(isFormulaRisk('-12.34')).toBe(true);
    expect(isFormulaRisk('-12.34', { allowSignedNumbers: true })).toBe(false);
    expect(isFormulaRisk("-1+cmd|'/C calc'!A0", { allowSignedNumbers: true })).toBe(true);
  });
});
