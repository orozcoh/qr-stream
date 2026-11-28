import { QrStreamError } from '../core/errors.js';
import type { QrMatrix } from './matrix.js';
import type { RasterImage } from './raster.js';

/**
 * One frame of module-resolution colours, four bytes per module (RGBA), in
 * row-major order. `data.length` must equal `matrix.size ** 2 * 4`.
 *
 * The source is deliberately dumb: a GIF decoder, a video, or a hand-built
 * gradient can all produce one. The renderer owns the clock and decides when a
 * new frame is shown.
 */
export interface ArtFrame {
  data: Uint8ClampedArray;
}

/**
 * An animated colour source. Frames are sampled at one pixel per QR module, so
 * the art can never make a module span a fractional pixel.
 *
 * `frameIndexAt` is pure: the renderer passes elapsed milliseconds and gets an
 * index. That keeps playback predictable across pause/resume and lets a host
 * build an art source from anything, not just a GIF.
 */
export interface ArtSource {
  /** Modules per side. Must match the QR version the renderer is using. */
  readonly size: number;
  readonly frameCount: number;
  /** Total loop length, in milliseconds. */
  readonly durationMs: number;
  /** Frame visible at `elapsedMs`; loops forever. */
  frameIndexAt(elapsedMs: number): number;
  frameAt(index: number): ArtFrame;
}

export interface ArtRasterOptions {
  /** Quiet zone in modules. Defaults to 4, the QR specification's minimum. */
  quietZone?: number;
  /**
   * Maximum Rec. 709 luma (0-1) for a dark module. Bright art is scaled down
   * until it fits; hue survives. Defaults to 0.2.
   */
  maxDarkLuma?: number;
  /**
   * Also colour light modules from the art, lifted to at least 85% luma. This
   * makes photographic art legible but eats contrast margin. Defaults to false.
   */
  duotone?: boolean;
  /**
   * Force the finder blocks and timing lines to pure black/white. Defaults to
   * true: they are the anchors a camera finder locks onto.
   */
  keepFunctionPatternsBlack?: boolean;
}

/** @internal */
export interface ResolvedArtRasterOptions {
  quietZone: number;
  maxDarkLuma: number;
  duotone: boolean;
  keepFunctionPatternsBlack: boolean;
}

export const DEFAULT_MAX_DARK_LUMA = 0.2;
/** Light band floor for duotone, as 0-255 luma. */
export const MIN_LIGHT_LUMA = 0.85 * 255;

const DEFAULT_QUIET_ZONE = 4;

function invalid(message: string): QrStreamError {
  return new QrStreamError('INVALID_ARGUMENT', message);
}

function resolveQuietZone(value: number | undefined): number {
  if (value === undefined) return DEFAULT_QUIET_ZONE;
  if (!Number.isInteger(value) || value < 0) {
    throw invalid(`quietZone must be a non-negative integer, got ${value}`);
  }
  return value;
}

function resolveLuma(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_DARK_LUMA;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw invalid(`maxDarkLuma must be a number from 0 to 1, got ${value}`);
  }
  return value;
}

/** Validate and fill in art options. Exported so the renderer rejects bad input before the paint loop. */
export function resolveArtRasterOptions(options: ArtRasterOptions = {}): ResolvedArtRasterOptions {
  return {
    quietZone: resolveQuietZone(options.quietZone),
    maxDarkLuma: resolveLuma(options.maxDarkLuma),
    duotone: options.duotone === true,
    keepFunctionPatternsBlack: options.keepFunctionPatternsBlack !== false,
  };
}

/** Finder plus its one-module separator: an 8×8 corner block. */
export function isFinderBlock(x: number, y: number, size: number): boolean {
  const near = 8;
  return (x < near && y < near) || (x >= size - near && y < near) || (x < near && y >= size - near);
}

/** Timing row 6 and column 6, between the finder separators. */
export function isTimingModule(x: number, y: number, size: number): boolean {
  const first = 8;
  const last = size - 9;
  return (y === 6 && x >= first && x <= last) || (x === 6 && y >= first && y <= last);
}

export function isFunctionPatternModule(x: number, y: number, size: number): boolean {
  return isFinderBlock(x, y, size) || isTimingModule(x, y, size);
}

function luma(red: number, green: number, blue: number): number {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * Expand a QR matrix into RGBA using a per-module colour frame.
 *
 * This is the pure half of GIF art: no DOM, no decoder, no clock. The renderer
 * hands in the frame that should be visible right now; tests can hand in a
 * synthetic one and decode the result with the same ZXing path as any other
 * frame.
 */
export function matrixToArtRGBA(
  matrix: QrMatrix,
  scale: number,
  frame: ArtFrame,
  options: ArtRasterOptions = {},
): RasterImage {
  if (!Number.isInteger(scale) || scale < 1) {
    throw new QrStreamError('INVALID_SCALE', `scale must be a positive integer, got ${scale}`);
  }

  const size = matrix.size;
  const expected = size * size * 4;
  if (frame.data.length !== expected) {
    throw invalid(`art frame is ${frame.data.length} bytes; a ${size}×${size} matrix needs ${expected}`);
  }

  const { quietZone, maxDarkLuma, duotone, keepFunctionPatternsBlack } = resolveArtRasterOptions(options);
  const modules = size + quietZone * 2;
  const width = modules * scale;
  const height = width;
  const data = new Uint8ClampedArray(width * height * 4);
  const maxDark = maxDarkLuma * 255;

  data.fill(255);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      const alpha = (frame.data[offset + 3] ?? 255) / 255;
      let red = (frame.data[offset] ?? 255) * alpha + 255 * (1 - alpha);
      let green = (frame.data[offset + 1] ?? 255) * alpha + 255 * (1 - alpha);
      let blue = (frame.data[offset + 2] ?? 255) * alpha + 255 * (1 - alpha);

      const dark = matrix.get(x, y);
      const isFunction = keepFunctionPatternsBlack && isFunctionPatternModule(x, y, size);

      if (isFunction) {
        red = dark ? 0 : 255;
        green = red;
        blue = red;
      } else if (dark) {
        const value = luma(red, green, blue);
        if (value > maxDark && value > 0) {
          const factor = maxDark / value;
          red *= factor;
          green *= factor;
          blue *= factor;
        }
      } else if (duotone) {
        const value = luma(red, green, blue);
        if (value < MIN_LIGHT_LUMA) {
          const mix = (MIN_LIGHT_LUMA - value) / Math.max(1, 255 - value);
          red += (255 - red) * mix;
          green += (255 - green) * mix;
          blue += (255 - blue) * mix;
        }
      } else {
        red = 255;
        green = 255;
        blue = 255;
      }

      const left = (x + quietZone) * scale;
      const top = (y + quietZone) * scale;

      for (let py = top; py < top + scale; py += 1) {
        let target = (py * width + left) * 4;
        for (let px = 0; px < scale; px += 1) {
          data[target] = red;
          data[target + 1] = green;
          data[target + 2] = blue;
          data[target + 3] = 255;
          target += 4;
        }
      }
    }
  }

  return { data, width, height };
}
