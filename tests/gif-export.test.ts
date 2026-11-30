import { GifReader } from 'omggif';
import { describe, expect, test } from 'vitest';
import type { GifFrame } from '../src/gif-export.js';
import { encodeGif } from '../src/gif-export.js';

function solidFrame(color: readonly [number, number, number], width = 2, height = 2, delayMs = 100): GifFrame {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = color[0];
    data[index * 4 + 1] = color[1];
    data[index * 4 + 2] = color[2];
    data[index * 4 + 3] = 255;
  }
  return { data, width, height, delayMs };
}

async function* frames(...values: GifFrame[]): AsyncGenerator<GifFrame> {
  for (const frame of values) yield frame;
}

function decodeGif(bytes: Uint8Array) {
  const reader = new GifReader(bytes);
  const decoded: { delayCs: number; rgba: Uint8ClampedArray }[] = [];
  for (let index = 0; index < reader.numFrames(); index += 1) {
    const pixels = new Uint8ClampedArray(reader.width * reader.height * 4);
    reader.decodeAndBlitFrameRGBA(index, pixels);
    decoded.push({ delayCs: reader.frameInfo(index).delay, rgba: pixels });
  }
  return { reader, frames: decoded };
}

const black = solidFrame([0, 0, 0]);
const white = solidFrame([255, 255, 255]);
const bw = [
  [0, 0, 0],
  [255, 255, 255],
] as const;

describe('encodeGif', () => {
  test('encodes exact two-colour frames, delay, size, and loop', async () => {
    const result = await encodeGif(frames(black, white), { palette: bw });
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(result.frameCount).toBe(2);
    expect(result.durationMs).toBe(200);
    expect(result.loop).toBe(true);

    const decoded = decodeGif(result.bytes);
    expect(decoded.reader.numFrames()).toBe(2);
    expect(decoded.reader.frameInfo(0).delay).toBe(10);
    expect(Array.from(decoded.frames[0]?.rgba ?? [])).toEqual(Array.from(black.data));
    expect(Array.from(decoded.frames[1]?.rgba ?? [])).toEqual(Array.from(white.data));
    expect(Buffer.from(result.bytes).includes(Buffer.from('NETSCAPE2.0'))).toBe(true);
  });

  test('loop: false writes no loop extension', async () => {
    const result = await encodeGif(frames(black, white), { palette: bw, loop: false });
    expect(result.loop).toBe(false);
    expect(Buffer.from(result.bytes).includes(Buffer.from('NETSCAPE2.0'))).toBe(false);
  });

  test('quantizes art-like frames when no palette is supplied', async () => {
    const width = 8;
    const height = 8;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < width * height; index += 1) {
      const x = index % width;
      const y = Math.floor(index / width);
      data[index * 4] = Math.round((x / (width - 1)) * 255);
      data[index * 4 + 1] = Math.round((y / (height - 1)) * 255);
      data[index * 4 + 2] = 64;
      data[index * 4 + 3] = 255;
    }

    const result = await encodeGif(frames({ data, width, height, delayMs: 100 }), {
      maxColors: 16,
    });
    expect(result.width).toBe(width);
    expect(result.height).toBe(height);
    expect(result.frameCount).toBe(1);
    expect(result.bytes.length).toBeGreaterThan(0);
  });

  test('rejects an empty iterable', async () => {
    await expect(encodeGif(frames())).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  test('rejects mismatched frame sizes', async () => {
    await expect(encodeGif(frames(black, solidFrame([0, 0, 0], 3, 2)))).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  test('rejects a pixel buffer with the wrong length', async () => {
    const bad: GifFrame = { data: new Uint8ClampedArray(3), width: 2, height: 2, delayMs: 100 };
    await expect(encodeGif(frames(bad))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  test('rejects invalid limits', async () => {
    for (const options of [{ maxColors: 1 }, { maxColors: 257 }, { maxBytes: 0 }, { maxFrames: 0 }]) {
      await expect(encodeGif(frames(black), options)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
    }

    const tooWide: GifFrame = {
      data: new Uint8ClampedArray(4097 * 4),
      width: 4097,
      height: 1,
      delayMs: 100,
    };
    await expect(encodeGif(frames(tooWide))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  test('enforces maxBytes after a frame', async () => {
    await expect(encodeGif(frames(black), { maxBytes: 10, palette: bw })).rejects.toMatchObject({
      code: 'RENDER_FAILED',
      details: { maxBytes: 10 },
    });
  });

  test('enforces maxFrames', async () => {
    await expect(encodeGif(frames(black, white), { maxFrames: 1 })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  test('aborts before the first frame', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(encodeGif(frames(black), { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test('aborts from onProgress', async () => {
    const controller = new AbortController();
    await expect(
      encodeGif(frames(black, white), {
        signal: controller.signal,
        onProgress: (progress) => {
          if (progress.frame === 1) controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('reports progress for every frame', async () => {
    const progress: { frame: number; bytes: number }[] = [];
    const result = await encodeGif(frames(black, white), {
      palette: bw,
      onProgress: (entry) => progress.push(entry),
    });

    expect(progress.map((entry) => entry.frame)).toEqual([1, 2]);
    expect(progress.at(-1)?.frame).toBe(result.frameCount);
    expect(progress.every((entry) => entry.bytes > 0)).toBe(true);
    for (let index = 1; index < progress.length; index += 1) {
      expect(progress[index]?.bytes).toBeGreaterThanOrEqual(progress[index - 1]?.bytes ?? 0);
    }
  });

  test('accepts a subarray view without corrupting pixels', async () => {
    const full = new Uint8ClampedArray(4 * 4 * 4);
    for (let index = 0; index < 4 * 4; index += 1) {
      full[index * 4] = 255;
      full[index * 4 + 3] = 255;
    }
    const view = full.subarray(16, 32);
    for (let index = 0; index < 4; index += 1) {
      view[index * 4] = 255;
      view[index * 4 + 1] = 255;
      view[index * 4 + 2] = 255;
      view[index * 4 + 3] = 255;
    }

    const result = await encodeGif(frames({ data: view, width: 2, height: 2, delayMs: 100 }), {
      palette: [
        [255, 0, 0],
        [255, 255, 255],
      ],
    });
    const decoded = decodeGif(result.bytes).frames[0];
    expect(Array.from(decoded?.rgba ?? [])).toEqual(Array.from(view));
  });
});
