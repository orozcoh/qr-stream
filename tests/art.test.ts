import { describe, expect, test } from 'vitest';
import { isFunctionPatternModule, matrixToArtRGBA, type ArtFrame } from '../src/qr/art';
import type { QrMatrix } from '../src/qr/matrix';

function matrixOf(size: number, isDark: (x: number, y: number) => boolean): QrMatrix {
  return {
    version: (size - 17) / 4,
    size,
    get: (x, y) => x >= 0 && y >= 0 && x < size && y < size && isDark(x, y),
  };
}

function frameOf(size: number, color: (x: number, y: number) => readonly [number, number, number, number]): ArtFrame {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      const [red, green, blue, alpha] = color(x, y);
      data[offset] = red;
      data[offset + 1] = green;
      data[offset + 2] = blue;
      data[offset + 3] = alpha;
    }
  }
  return { data };
}

function pixel(
  image: { data: Uint8ClampedArray; width: number },
  x: number,
  y: number,
  quietZone = 4,
): [number, number, number, number] {
  const offset = ((y + quietZone) * image.width + (x + quietZone)) * 4;
  return [
    image.data[offset] as number,
    image.data[offset + 1] as number,
    image.data[offset + 2] as number,
    image.data[offset + 3] as number,
  ];
}

function luma(red: number, green: number, blue: number): number {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

describe('matrixToArtRGBA', () => {
  test('clamps a dark module to maxDarkLuma while keeping its hue', () => {
    const size = 21;
    const matrix = matrixOf(size, () => true);
    const frame = frameOf(size, () => [255, 0, 0, 255]);
    const image = matrixToArtRGBA(matrix, 1, frame, {
      maxDarkLuma: 0.2,
      keepFunctionPatternsBlack: false,
    });

    const [red, green, blue] = pixel(image, 10, 10);
    expect(luma(red, green, blue)).toBeLessThanOrEqual(0.2 * 255 + 1);
    expect(red).toBeGreaterThan(blue);
  });

  test('keeps finder blocks and timing lines black and white', () => {
    const size = 21;
    // (7, 7) is the finder separator: light in a real matrix.
    const matrix = matrixOf(size, (x, y) => !(x === 7 && y === 7));
    const frame = frameOf(size, () => [255, 0, 0, 255]);
    const image = matrixToArtRGBA(matrix, 1, frame, {
      maxDarkLuma: 0.2,
      duotone: true,
      keepFunctionPatternsBlack: true,
    });

    expect(pixel(image, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(pixel(image, 3, 3)).toEqual([0, 0, 0, 255]);
    expect(pixel(image, 8, 6)).toEqual([0, 0, 0, 255]);
    expect(pixel(image, 7, 7)).toEqual([255, 255, 255, 255]);
    expect(pixel(image, 10, 10)).not.toEqual([0, 0, 0, 255]);
  });

  test('duotone lifts light modules to the light band', () => {
    const size = 21;
    const matrix = matrixOf(size, () => false);
    const frame = frameOf(size, () => [0, 0, 255, 255]);

    const plain = matrixToArtRGBA(matrix, 1, frame, {
      keepFunctionPatternsBlack: false,
      duotone: false,
    });
    expect(pixel(plain, 10, 10)).toEqual([255, 255, 255, 255]);

    const duotone = matrixToArtRGBA(matrix, 1, frame, {
      keepFunctionPatternsBlack: false,
      duotone: true,
    });
    const [red, green, blue] = pixel(duotone, 10, 10);
    expect(luma(red, green, blue)).toBeGreaterThanOrEqual(0.85 * 255 - 1);
    expect(blue).toBe(255);
    expect(red).toBeGreaterThan(0);
  });

  test('flattens transparent art onto white before clamping', () => {
    const size = 21;
    const matrix = matrixOf(size, () => true);
    const frame = frameOf(size, () => [0, 0, 0, 0]);
    const image = matrixToArtRGBA(matrix, 1, frame, {
      keepFunctionPatternsBlack: false,
    });

    // Fully transparent becomes white, then the dark clamp darkens it neutrally.
    const [red, green, blue] = pixel(image, 10, 10);
    expect(luma(red, green, blue)).toBeLessThanOrEqual(0.2 * 255 + 1);
    expect(red).toBe(green);
    expect(green).toBe(blue);
  });

  test('leaves the quiet zone white', () => {
    const size = 21;
    const matrix = matrixOf(size, () => true);
    const frame = frameOf(size, () => [0, 0, 255, 255]);
    const image = matrixToArtRGBA(matrix, 1, frame);

    expect(Array.from(image.data.slice(0, 4))).toEqual([255, 255, 255, 255]);
    const last = image.data.length - 4;
    expect(Array.from(image.data.slice(last, last + 4))).toEqual([255, 255, 255, 255]);
  });

  test('rejects a frame whose size does not match the matrix', () => {
    const matrix = matrixOf(21, () => true);
    const frame = frameOf(20, () => [0, 0, 0, 255]);
    expect(() => matrixToArtRGBA(matrix, 1, frame)).toThrowError(/art frame/);
  });

  test('rejects fractional scale and out-of-range options', () => {
    const matrix = matrixOf(21, () => true);
    const frame = frameOf(21, () => [0, 0, 0, 255]);
    expect(() => matrixToArtRGBA(matrix, 1.5, frame)).toThrowError(/positive integer/);
    expect(() => matrixToArtRGBA(matrix, 1, frame, { maxDarkLuma: 1.5 })).toThrowError(/0 to 1/);
    expect(() => matrixToArtRGBA(matrix, 1, frame, { quietZone: 1.5 })).toThrowError(/non-negative integer/);
  });
});

describe('isFunctionPatternModule', () => {
  test('covers finders, separators, and timing lines only', () => {
    expect(isFunctionPatternModule(0, 0, 21)).toBe(true);
    expect(isFunctionPatternModule(7, 7, 21)).toBe(true);
    expect(isFunctionPatternModule(8, 6, 21)).toBe(true);
    expect(isFunctionPatternModule(6, 8, 21)).toBe(true);
    expect(isFunctionPatternModule(10, 10, 21)).toBe(false);
    expect(isFunctionPatternModule(8, 8, 21)).toBe(false);
  });
});
