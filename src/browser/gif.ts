import { QrStreamError } from '../core/errors.js';
import type { ArtFrame, ArtSource } from '../qr/art.js';
import { DEFAULT_MAX_GIF_BYTES } from './gif-support.js';

/**
 * A decoded GIF, downscaled to one pixel per QR module.
 *
 * Frames are cached at module resolution, so painting one is a single
 * `putImageData`. `animated` is false when only the first frame could be
 * decoded via `createImageBitmap`; `truncated` says whether the frame or
 * memory cap stopped the decoder early.
 */
export interface GifArt extends ArtSource {
  readonly truncated: boolean;
  readonly animated: boolean;
  /** Milliseconds each frame is shown, in `frameAt` order. */
  readonly frameDurationsMs: readonly number[];
}

export interface GifArtOptions {
  /** Modules per side: `version * 4 + 17` for the QR version in use. */
  size: number;
  /** Frames to keep. Defaults to 240, further capped by a 32 MB cache budget. */
  maxFrames?: number;
  /** Reject a source larger than this before decoding. Defaults to 20 MiB. */
  maxSourceBytes?: number;
  /** Cancel a URL fetch or an in-progress decode. */
  signal?: AbortSignal;
}

interface GifFrame extends ArtFrame {
  durationMs: number;
}

interface DecodedImage {
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly duration: number | null;
  close(): void;
}

interface DecoderTrack {
  readonly frameCount: number;
}

interface DecoderTracks {
  readonly ready: Promise<void>;
  readonly selectedTrack: DecoderTrack | null;
}

interface ImageDecoderInstance {
  readonly tracks: DecoderTracks;
  decode(options: { frameIndex: number }): Promise<{ image: DecodedImage }>;
  close(): void;
}

type ImageDecoderCtor = new (init: { data: Uint8Array; type: string }) => ImageDecoderInstance;

type CreateImageBitmapLike = (source: Blob) => Promise<ImageBitmap>;

const DEFAULT_MAX_FRAMES = 240;
const MAX_CACHED_BYTES = 32 * 1024 * 1024;
const DEFAULT_FRAME_MS = 100;
const MIN_FRAME_MS = 20;

function invalid(message: string): QrStreamError {
  return new QrStreamError('INVALID_ARGUMENT', message);
}

function validateSize(size: number): void {
  if (!Number.isInteger(size) || size < 21 || size > 177 || (size - 17) % 4 !== 0) {
    throw invalid(`size must be a QR module count (version * 4 + 17), got ${size}`);
  }
}

function validateMaxFrames(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_FRAMES;
  if (!Number.isInteger(value) || value < 1) {
    throw invalid(`maxFrames must be a positive integer, got ${value}`);
  }
  return value;
}

function validateMaxSourceBytes(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_GIF_BYTES;
  if (!Number.isInteger(value) || value < 1) {
    throw invalid(`maxSourceBytes must be a positive integer, got ${value}`);
  }
  return value;
}

function abortError(): DOMException {
  return new DOMException('The GIF load was aborted.', 'AbortError');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError();
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

async function loadSource(source: string | Blob, signal: AbortSignal | undefined): Promise<Blob> {
  if (source instanceof Blob) return source;
  if (typeof source !== 'string' || source.trim() === '') {
    throw invalid('gif source must be a URL string or a Blob');
  }

  try {
    const response = await fetch(source, signal === undefined ? {} : { signal });
    if (!response.ok) {
      throw new QrStreamError('ART_LOAD_FAILED', `The GIF could not be loaded (HTTP ${response.status}).`, {
        recovery: 'retry',
        details: { status: response.status, url: source },
      });
    }
    return await response.blob();
  } catch (cause) {
    if (cause instanceof QrStreamError || isAbortError(cause)) throw cause;
    throw new QrStreamError('ART_LOAD_FAILED', 'The GIF could not be loaded.', {
      cause,
      recovery: 'retry',
      details: { url: source },
    });
  }
}

function frameDuration(duration: number | null): number {
  if (duration === null || !Number.isFinite(duration) || duration <= 0) return DEFAULT_FRAME_MS;
  return Math.max(MIN_FRAME_MS, duration / 1000);
}

function canvasContext(size: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) throw new QrStreamError('RENDER_FAILED', 'canvas 2d context unavailable');
  return context;
}

function drawSquare(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  width: number,
  height: number,
  size: number,
): void {
  const side = Math.min(width, height);
  const sx = (width - side) / 2;
  const sy = (height - side) / 2;

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, sx, sy, side, side, 0, 0, size, size);
}

function singleFrameArt(size: number, frame: GifFrame, animated: boolean, truncated: boolean): GifArt {
  return {
    size,
    frameCount: 1,
    durationMs: frame.durationMs,
    truncated,
    animated,
    frameDurationsMs: [frame.durationMs],
    frameIndexAt: () => 0,
    frameAt(index: number): ArtFrame {
      if (index !== 0) throw invalid(`frame index ${index} is out of range`);
      return frame;
    },
  };
}

/**
 * Last-resort path for browsers without `ImageDecoder`: decode the default
 * (first) image with `createImageBitmap`. The art is static, but the upload
 * still works instead of failing the sender.
 */
async function decodeStaticFrame(blob: Blob, size: number, signal: AbortSignal | undefined): Promise<GifArt> {
  const createBitmap = (globalThis as { createImageBitmap?: CreateImageBitmapLike }).createImageBitmap;
  if (typeof createBitmap !== 'function') {
    throw new QrStreamError('UNSUPPORTED_RUNTIME', 'GIF art needs ImageDecoder or createImageBitmap in this browser.', {
      recovery: 'upgrade-browser',
    });
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createBitmap(blob);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new QrStreamError('ART_DECODE_FAILED', 'The GIF could not be decoded.', {
      cause,
      recovery: 'change-input',
    });
  }

  try {
    throwIfAborted(signal);
    const context = canvasContext(size);
    drawSquare(context, bitmap, bitmap.width, bitmap.height, size);
    const data = context.getImageData(0, 0, size, size).data;
    return singleFrameArt(size, { data, durationMs: DEFAULT_FRAME_MS }, false, false);
  } finally {
    bitmap.close();
  }
}

async function decodeAnimated(
  blob: Blob,
  size: number,
  Ctor: ImageDecoderCtor,
  maxFrames: number,
  signal: AbortSignal | undefined,
): Promise<GifArt> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch (cause) {
    throw new QrStreamError('ART_LOAD_FAILED', 'The GIF could not be read.', { cause, recovery: 'retry' });
  }
  throwIfAborted(signal);

  const decoder = new Ctor({ data: bytes, type: 'image/gif' });

  try {
    await decoder.tracks.ready;
    throwIfAborted(signal);

    const track = decoder.tracks.selectedTrack;
    const total = track?.frameCount ?? 0;
    if (total < 1) {
      throw new QrStreamError('ART_DECODE_FAILED', 'The GIF has no frames.', { recovery: 'change-input' });
    }

    const bytesPerFrame = size * size * 4;
    const budgetFrames = Math.max(1, Math.floor(MAX_CACHED_BYTES / bytesPerFrame));
    const count = Math.max(1, Math.min(total, maxFrames, budgetFrames));

    const context = canvasContext(size);
    const frames: GifFrame[] = [];

    for (let index = 0; index < count; index += 1) {
      throwIfAborted(signal);

      const { image } = await decoder.decode({ frameIndex: index });

      try {
        drawSquare(context, image as unknown as CanvasImageSource, image.displayWidth, image.displayHeight, size);
        frames.push({
          data: context.getImageData(0, 0, size, size).data,
          durationMs: frameDuration(image.duration),
        });
      } finally {
        image.close();
      }
    }

    const frameDurationsMs = frames.map((frame) => frame.durationMs);
    const ends: number[] = [];
    let elapsed = 0;
    for (const duration of frameDurationsMs) {
      elapsed += duration;
      ends.push(elapsed);
    }
    const durationMs = elapsed;
    const last = frames.length - 1;

    return {
      size,
      frameCount: frames.length,
      durationMs,
      truncated: total > count,
      animated: true,
      frameDurationsMs,
      frameIndexAt(elapsedMs: number): number {
        if (durationMs <= 0 || !Number.isFinite(elapsedMs)) return 0;
        const at = ((elapsedMs % durationMs) + durationMs) % durationMs;
        let low = 0;
        let high = last;

        while (low < high) {
          const mid = (low + high) >> 1;
          if (at < (ends[mid] as number)) high = mid;
          else low = mid + 1;
        }
        return low;
      },
      frameAt(index: number): ArtFrame {
        const frame = frames[index];
        if (frame === undefined) throw invalid(`frame index ${index} is out of range`);
        return frame;
      },
    };
  } catch (cause) {
    if (cause instanceof QrStreamError || isAbortError(cause)) throw cause;
    throw new QrStreamError('ART_DECODE_FAILED', 'The GIF could not be decoded.', {
      cause,
      recovery: 'change-input',
    });
  } finally {
    decoder.close();
  }
}

/**
 * Decode a GIF into module-resolution art.
 *
 * `ImageDecoder` gives all frames (Chrome/Edge 94+, Firefox 133+ desktop,
 * Safari 27.3+). Anywhere else — or if that decoder fails — the first frame is
 * decoded with `createImageBitmap`, so the upload still produces a static
 * coloured code instead of failing the sender. The GIF is centre-cropped to a
 * square and flattened onto white, so transparency reads as light modules.
 */
export async function createGifArt(source: string | Blob, options: GifArtOptions): Promise<GifArt> {
  const { size, signal } = options;
  validateSize(size);
  const maxFrames = validateMaxFrames(options.maxFrames);
  const maxSourceBytes = validateMaxSourceBytes(options.maxSourceBytes);

  const blob = await loadSource(source, signal);
  throwIfAborted(signal);

  if (blob.size > maxSourceBytes) {
    const sourceMb = (blob.size / (1024 * 1024)).toFixed(1);
    const limitMb = Math.round(maxSourceBytes / (1024 * 1024));
    throw new QrStreamError('ART_LOAD_FAILED', `The GIF is ${sourceMb} MB; the limit is ${limitMb} MB.`, {
      recovery: 'change-input',
      details: { bytes: blob.size, maxBytes: maxSourceBytes },
    });
  }

  const Ctor = (globalThis as { ImageDecoder?: ImageDecoderCtor }).ImageDecoder;
  let animatedError: unknown = null;

  if (Ctor !== undefined) {
    try {
      return await decodeAnimated(blob, size, Ctor, maxFrames, signal);
    } catch (cause) {
      if (isAbortError(cause)) throw cause;
      // Fall through to the static first frame. A corrupt GIF fails there too.
      animatedError = cause;
    }
  }

  try {
    return await decodeStaticFrame(blob, size, signal);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    if (animatedError !== null) {
      // The animated path already had the better diagnosis; the static fallback
      // is only a contingency.
      throw new QrStreamError('ART_DECODE_FAILED', 'The GIF could not be decoded.', {
        cause: animatedError,
        recovery: 'change-input',
      });
    }
    throw cause;
  }
}
