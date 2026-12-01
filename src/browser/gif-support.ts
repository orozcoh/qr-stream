/** Default source-size cap for an uploaded GIF: 20 MiB. */
export const DEFAULT_MAX_GIF_BYTES = 20 * 1024 * 1024;

/**
 * What GIF art can do in this browser:
 *
 * - `animated`: `ImageDecoder` and a canvas document are available.
 * - `static`: only `createImageBitmap`; the first frame can be shown.
 * - `none`: neither, or no document (workers and SSR); hide the GIF art UI.
 *
 * This describes the current main-thread decoder, not an abstract browser
 * capability: a worker can have `ImageDecoder` and still answer `none`.
 */
export type GifArtSupport = 'animated' | 'static' | 'none';

export function gifArtSupport(): GifArtSupport {
  if (typeof (globalThis as { document?: unknown }).document === 'undefined') return 'none';
  if ((globalThis as { ImageDecoder?: unknown }).ImageDecoder !== undefined) return 'animated';
  if (typeof (globalThis as { createImageBitmap?: unknown }).createImageBitmap === 'function') {
    return 'static';
  }
  return 'none';
}
