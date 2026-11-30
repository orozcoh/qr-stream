import { describe, expect, test } from 'vitest';
import { normalizeFrameText } from '../src/core/text';
import { MAX_FRAME_TEXT_BYTES } from '../src/core/types';

describe('normalizeFrameText', () => {
  test('undefined, empty, and whitespace-only text is empty', () => {
    expect(normalizeFrameText(undefined).length).toBe(0);
    expect(normalizeFrameText('').length).toBe(0);
    expect(normalizeFrameText('   \n\t ').length).toBe(0);
  });

  test('strips controls, NUL, and bidi overrides', () => {
    const bytes = normalizeFrameText('a\u0000b\u202ec\u2066d');
    expect(new TextDecoder().decode(bytes)).toBe('a b c d');
  });

  test('strips the Arabic letter mark and invisible format characters', () => {
    const bytes = normalizeFrameText('a\u061cb\u200bc\u2060d\ufeffe');
    expect(new TextDecoder().decode(bytes)).toBe('a b c d e');
  });

  test('a truncated view does not retain the full input buffer', () => {
    const bytes = normalizeFrameText('a'.repeat(10_000));
    expect(bytes.length).toBe(MAX_FRAME_TEXT_BYTES);
    expect(bytes.buffer.byteLength).toBe(MAX_FRAME_TEXT_BYTES);
  });

  test('collapses whitespace and trims', () => {
    expect(new TextDecoder().decode(normalizeFrameText('  hello\n\n world  '))).toBe('hello world');
  });

  test('truncates to 100 UTF-8 bytes on a code-point boundary', () => {
    const ascii = normalizeFrameText('a'.repeat(MAX_FRAME_TEXT_BYTES + 1));
    expect(ascii.length).toBe(MAX_FRAME_TEXT_BYTES);

    const accented = normalizeFrameText('é'.repeat(60));
    expect(accented.length).toBe(MAX_FRAME_TEXT_BYTES);
    expect(new TextDecoder().decode(accented)).toBe('é'.repeat(50));

    const emoji = normalizeFrameText('😀'.repeat(30));
    expect(emoji.length).toBe(100);
    expect(new TextDecoder().decode(emoji)).toBe('😀'.repeat(25));
  });
});
