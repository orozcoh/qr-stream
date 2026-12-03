import { describe, expect, test } from 'vitest';
import { assertStagedHead } from '../scripts/release-head.mjs';

const staged = 'a'.repeat(40);
const later = 'b'.repeat(40);

describe('assertStagedHead', () => {
  test('accepts the commit whose tarball was staged', () => {
    expect(() => assertStagedHead(staged, staged)).not.toThrow();
  });

  test('refuses a HEAD that moved past the staged commit', () => {
    expect(() => assertStagedHead(later, staged)).toThrow(/is not the staged commit/);
  });

  test('refuses a HEAD that is behind the staged commit', () => {
    expect(() => assertStagedHead(staged, later)).toThrow(/is not the staged commit/);
  });

  test('names both commits so the operator can see which one to check out', () => {
    try {
      assertStagedHead(later, staged);
      throw new Error('expected a refusal');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain(later.slice(0, 7));
      expect(message).toContain(staged.slice(0, 7));
      expect(message).toMatch(/do not pull/i);
    }
  });

  test('refuses a resume with no staged commit at all', () => {
    expect(() => assertStagedHead(staged, undefined)).toThrow(/--expect-head/);
  });

  test('refuses an empty staged commit', () => {
    expect(() => assertStagedHead(staged, '')).toThrow(/--expect-head/);
  });
});
