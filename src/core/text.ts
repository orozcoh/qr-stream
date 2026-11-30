import { MAX_FRAME_TEXT_BYTES } from './types.js';

/** Trim to a byte budget without cutting a multi-byte code point in half. */
export function truncateUtf8(text: string, maxBytes: number): Uint8Array {
  const full = new TextEncoder().encode(text);
  if (full.length <= maxBytes) return full;

  let end = maxBytes;
  while (end > 0 && ((full[end] as number) & 0b1100_0000) === 0b1000_0000) end -= 1;
  // Copy, not subarray: the writer holds this view for the stream's lifetime,
  // and a subarray would retain the whole (possibly oversized) input buffer.
  return full.slice(0, end);
}

/**
 * Control characters, bidi controls, invisible format characters, and
 * line/paragraph separators are unsafe in a label that a generic scanner
 * renders. They can hide text or reorder it; replace them with spaces so the
 * visible message stays what it appears to be.
 *
 * ZWNJ (U+200C) and ZWJ (U+200D) are intentionally kept: they are meaningful
 * in Persian/Arabic and in emoji sequences. The accepted set is this class,
 * not every Unicode format character.
 */
/* eslint-disable no-control-regex -- the class must strip control and bidi characters */
const UNSAFE_FRAME_TEXT =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g;
/* eslint-enable no-control-regex */

/**
 * Normalize the optional readable prefix of a wire 2 frame.
 *
 * Returns an empty array when the input is empty, whitespace-only, or consists
 * only of stripped characters; the writer treats that as "no frame text" and
 * keeps the wire 1 layout.
 */
export function normalizeFrameText(text: string | undefined): Uint8Array {
  if (text === undefined) return new Uint8Array(0);
  const cleaned = text.replace(UNSAFE_FRAME_TEXT, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length === 0 ? new Uint8Array(0) : truncateUtf8(cleaned, MAX_FRAME_TEXT_BYTES);
}
