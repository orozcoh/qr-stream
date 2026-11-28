/** Default source-size cap for an uploaded GIF: 20 MiB. */
export const DEFAULT_MAX_GIF_BYTES = 20 * 1024 * 1024;

/**
 * What GIF art can do in this browser:
 *
 * - `animated`: `ImageDecoder` is available.
 * - `static`: only `createImageBitmap`; the first frame can be shown.
 * - `none`: neither; callers should hide the GIF art UI.
 */
export type GifArtSupport = 'animated' | 'static' | 'none';

export function gifArtSupport(): GifArtSupport {
  if ((globalThis as { ImageDecoder?: unknown }).ImageDecoder !== undefined) return 'animated';
  if (typeof (globalThis as { createImageBitmap?: unknown }).createImageBitmap === 'function') {
    return 'static';
  }
  return 'none';
}
