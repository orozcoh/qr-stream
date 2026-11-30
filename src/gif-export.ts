import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import { QrStreamError } from './core/errors.js';

const DEFAULT_MAX_COLORS = 256;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_FRAMES = 10_000;
const MAX_DIMENSION = 4096;
const MIN_DELAY_MS = 20;

export interface GifFrame {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  delayMs: number;
}

export interface GifProgress {
  frame: number;
  total?: number;
  bytes: number;
}

export interface GifOptions {
  loop?: boolean;
  palette?: readonly (readonly [number, number, number])[];
  maxColors?: number;
  maxBytes?: number;
  maxFrames?: number;
  signal?: AbortSignal;
  onProgress?(progress: GifProgress): void;
}

export interface GifResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  frameCount: number;
  durationMs: number;
  loop: boolean;
}

function invalid(message: string): QrStreamError {
  return new QrStreamError('INVALID_ARGUMENT', message);
}

function gifTooLarge(bytes: number, maxBytes: number): QrStreamError {
  return new QrStreamError('RENDER_FAILED', 'The GIF exceeds the maximum size.', {
    recovery: 'change-input',
    details: { bytes, maxBytes },
  });
}

function resolveInteger(name: string, value: number | undefined, fallback: number, min: number, max: number): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
    throw invalid(`${name} must be an integer from ${min} to ${max}, got ${resolved}`);
  }
  return resolved;
}

function resolvePositiveInteger(name: string, value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw invalid(`${name} must be a positive integer, got ${resolved}`);
  }
  return resolved;
}

function toEncoderPalette(palette: readonly (readonly [number, number, number])[]): number[][] {
  if (palette.length < 2 || palette.length > 256) {
    throw invalid(`palette must contain 2 to 256 colours, got ${palette.length}`);
  }

  return palette.map((color, index) => {
    if (!Array.isArray(color) || color.length !== 3) {
      throw invalid(`palette[${index}] must be a [red, green, blue] tuple`);
    }
    for (const channel of color) {
      if (!Number.isInteger(channel) || channel < 0 || channel > 255) {
        throw invalid(`palette[${index}] channels must be integers from 0 to 255`);
      }
    }
    return [color[0], color[1], color[2]];
  });
}

function abortError(): DOMException {
  return new DOMException('The GIF export was aborted.', 'AbortError');
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function validateFrame(frame: GifFrame, width: number, height: number): void {
  if (!(frame.data instanceof Uint8Array) && !(frame.data instanceof Uint8ClampedArray)) {
    throw invalid('frame.data must be a Uint8Array or Uint8ClampedArray');
  }
  if (!Number.isInteger(frame.width) || frame.width < 1 || frame.width > MAX_DIMENSION) {
    throw invalid(`frame.width must be an integer from 1 to ${MAX_DIMENSION}, got ${frame.width}`);
  }
  if (!Number.isInteger(frame.height) || frame.height < 1 || frame.height > MAX_DIMENSION) {
    throw invalid(`frame.height must be an integer from 1 to ${MAX_DIMENSION}, got ${frame.height}`);
  }
  if (width !== 0 && (frame.width !== width || frame.height !== height)) {
    throw invalid(`frame size ${frame.width}×${frame.height} does not match ${width}×${height}`);
  }
  if (!Number.isFinite(frame.delayMs) || frame.delayMs <= 0) {
    throw invalid(`frame.delayMs must be a positive number, got ${frame.delayMs}`);
  }
  if (frame.data.length !== frame.width * frame.height * 4) {
    throw invalid(
      `frame.data is ${frame.data.length} bytes; a ${frame.width}×${frame.height} frame needs ${frame.width * frame.height * 4}`,
    );
  }
}

/**
 * Encode any RGBA frame iterable as a GIF.
 *
 * The encoder is pure JavaScript: no canvas, DOM, or worker requirement. It
 * returns bytes; the host decides how to download or persist them.
 */
export async function encodeGif(frames: AsyncIterable<GifFrame>, options: GifOptions = {}): Promise<GifResult> {
  const maxColors = resolveInteger('maxColors', options.maxColors, DEFAULT_MAX_COLORS, 2, 256);
  const maxBytes = resolvePositiveInteger('maxBytes', options.maxBytes, DEFAULT_MAX_BYTES);
  const maxFrames = resolveInteger('maxFrames', options.maxFrames, DEFAULT_MAX_FRAMES, 1, DEFAULT_MAX_FRAMES);
  const loop = options.loop !== false;
  const fixedPalette = options.palette === undefined ? null : toEncoderPalette(options.palette);
  const gif = GIFEncoder();

  let width = 0;
  let height = 0;
  let frameCount = 0;
  let durationMs = 0;

  try {
    for await (const frame of frames) {
      if (options.signal?.aborted === true) throw abortError();
      validateFrame(frame, width, height);
      if (frameCount >= maxFrames) {
        throw invalid(`the GIF exceeds the ${maxFrames}-frame limit`);
      }

      if (frameCount === 0) {
        width = frame.width;
        height = frame.height;
      }

      const rgba =
        frame.data.byteOffset === 0 && frame.data.byteLength === frame.data.buffer.byteLength
          ? frame.data
          : new Uint8ClampedArray(frame.data);
      const delay = Math.max(MIN_DELAY_MS, Math.round(frame.delayMs / 10) * 10);
      const palette = fixedPalette ?? quantize(rgba, maxColors, { format: 'rgb565' });
      const index = applyPalette(rgba, palette, 'rgb565');
      const paletteForFrame = fixedPalette !== null && frameCount > 0 ? undefined : palette;

      gif.writeFrame(index, width, height, {
        ...(paletteForFrame === undefined ? {} : { palette: paletteForFrame }),
        delay,
        dispose: 2,
        ...(frameCount === 0 ? { repeat: loop ? 0 : -1 } : {}),
      });

      frameCount += 1;
      durationMs += delay;

      const bytes = gif.bytesView().length;
      if (bytes > maxBytes) throw gifTooLarge(bytes, maxBytes);
      options.onProgress?.({ frame: frameCount, bytes });
    }

    if (frameCount === 0) throw invalid('at least one frame is required');

    gif.finish();
    const finalBytes = gif.bytesView().length;
    if (finalBytes > maxBytes) throw gifTooLarge(finalBytes, maxBytes);

    return { bytes: gif.bytes(), width, height, frameCount, durationMs, loop };
  } catch (cause) {
    if (cause instanceof QrStreamError || isAbortError(cause)) throw cause;
    throw new QrStreamError('RENDER_FAILED', 'The GIF could not be encoded.', {
      cause,
      recovery: 'retry',
    });
  }
}
