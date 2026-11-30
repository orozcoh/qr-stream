import { QrStreamError } from '../core/errors.js';
import type { QrStreamWriter } from '../core/writer.js';
import { matrixToArtRGBA, type ArtRasterOptions, type ArtSource } from './art.js';
import { packetToMatrix } from './matrix.js';
import { matrixToRGBA, type RasterImage } from './raster.js';

const DEFAULT_FPS = 10;
const DEFAULT_SCALE = 4;
const DEFAULT_QUIET_ZONE = 4;
const MAX_FRAMES = 10_000;
const MAX_SCALE = 8;
const MAX_QUIET_ZONE = 16;

export interface QrStreamFrame {
  image: RasterImage;
  symbolIdx: number;
  delayMs: number;
  elapsedMs: number;
}

export interface QrStreamFramesOptions {
  writer: QrStreamWriter;
  frames?: number;
  scale?: number;
  quietZone?: number;
  fps?: number;
  art?: ArtSource;
  artOptions?: ArtRasterOptions;
  signal?: AbortSignal;
}

function invalid(message: string): QrStreamError {
  return new QrStreamError('INVALID_ARGUMENT', message);
}

function resolveInteger(name: string, value: number | undefined, fallback: number, min: number, max: number): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
    throw invalid(`${name} must be an integer from ${min} to ${max}, got ${resolved}`);
  }
  return resolved;
}

/** Quantize a frame rate to a GIF-compatible 10 ms delay, with a 20 ms floor. */
export function quantizeFrameDelay(fps: number): number {
  if (!Number.isFinite(fps) || fps < 1 || fps > 30) {
    throw invalid(`fps must be a number from 1 to 30, got ${fps}`);
  }
  return Math.max(20, Math.round(1000 / fps / 10) * 10);
}

function abortError(): DOMException {
  return new DOMException('The frame export was aborted.', 'AbortError');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError();
}

/**
 * Yield a finite sequence of QR frames at module resolution.
 *
 * This is the encoder-agnostic half of GIF export. It owns packet selection,
 * fixed-size rasterisation, and art timing, but no GIF or DOM code.
 */
export async function* createQrStreamFrames(options: QrStreamFramesOptions): AsyncGenerator<QrStreamFrame> {
  const { writer, art, artOptions, signal } = options;
  const scale = resolveInteger('scale', options.scale, DEFAULT_SCALE, 1, MAX_SCALE);
  const quietZone = resolveInteger('quietZone', options.quietZone, DEFAULT_QUIET_ZONE, 0, MAX_QUIET_ZONE);
  const delayMs = quantizeFrameDelay(options.fps ?? DEFAULT_FPS);
  const frames = resolveInteger('frames', options.frames, Math.ceil(1.75 * writer.k), 1, MAX_FRAMES);

  if (art !== undefined) {
    const expectedSize = writer.version * 4 + 17;
    if (art.size !== expectedSize) {
      throw invalid(`art is ${art.size} modules per side; QR version ${writer.version} needs ${expectedSize}`);
    }
    if (!Number.isInteger(art.frameCount) || art.frameCount < 1) {
      throw invalid(`art must provide at least one frame, got ${art.frameCount}`);
    }
  }

  const iterator = writer.packets()[Symbol.asyncIterator]();
  let elapsedMs = 0;

  try {
    for (let index = 0; index < frames; index += 1) {
      throwIfAborted(signal);
      const { value: packet, done } = await iterator.next();
      if (done || packet === undefined) {
        throw invalid('writer ended before the requested frame count');
      }

      const matrix = packetToMatrix(packet, writer.version);
      const image =
        art === undefined
          ? matrixToRGBA(matrix, scale, { quietZone })
          : matrixToArtRGBA(matrix, scale, art.frameAt(art.frameIndexAt(elapsedMs)), {
              ...artOptions,
              quietZone,
            });

      yield { image, symbolIdx: index, delayMs, elapsedMs };
      elapsedMs += delayMs;
    }
  } finally {
    await iterator.return?.(undefined);
  }
}
