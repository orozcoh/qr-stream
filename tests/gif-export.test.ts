import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { GifReader } from 'omggif';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createZXingDecoder } from '../src/browser/decoders/zxing.js';
import { decodePacket } from '../src/core/packet.js';
import { createQrStreamWriter } from '../src/core/writer.js';
import { encodeGif, encodeQrStreamGif } from '../src/gif-export.js';
import type { GifFrame } from '../src/gif-export.js';
import type { ArtSource } from '../src/qr/art.js';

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

const require = createRequire(import.meta.url);
let decoder: Awaited<ReturnType<typeof createZXingDecoder>>;

beforeAll(async () => {
  const wasm = readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
  vi.stubGlobal('fetch', async () => new Response(wasm, { headers: { 'content-type': 'application/wasm' } }));
  decoder = await createZXingDecoder({ wasmUrl: 'https://test.invalid/zxing_reader.wasm' });
});

afterAll(() => vi.unstubAllGlobals());

async function qrWriter(payload = '{"gif":true}') {
  return createQrStreamWriter(new TextEncoder().encode(payload), {
    filename: 'gif.json',
    preset: 'fast',
    sessionId: 12345,
  });
}

function artOf(size: number, frameCount = 2, durationMs = 1000): ArtSource {
  const palette: (readonly [number, number, number])[] = [
    [255, 0, 0],
    [0, 0, 255],
    [0, 255, 0],
  ];
  const frames = Array.from({ length: frameCount }, (_, index) => {
    const color = palette[index % palette.length] as readonly [number, number, number];
    const data = new Uint8ClampedArray(size * size * 4);
    for (let pixel = 0; pixel < size * size; pixel += 1) {
      data[pixel * 4] = color[0];
      data[pixel * 4 + 1] = color[1];
      data[pixel * 4 + 2] = color[2];
      data[pixel * 4 + 3] = 255;
    }
    return data;
  });

  const frameMs = durationMs / frameCount;
  return {
    size,
    frameCount,
    durationMs,
    frameIndexAt: (elapsedMs) => (frameMs > 0 ? Math.floor(elapsedMs / frameMs) % frameCount : 0),
    frameAt: (index) => {
      const data = frames[index];
      if (data === undefined) throw new Error(`unexpected art frame ${index}`);
      return { data };
    },
  };
}

function gradientArt(size: number): ArtSource {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      data[offset] = Math.round((x / (size - 1)) * 255);
      data[offset + 1] = Math.round((y / (size - 1)) * 255);
      data[offset + 2] = 96;
      data[offset + 3] = 255;
    }
  }

  return {
    size,
    frameCount: 1,
    durationMs: 0,
    frameIndexAt: () => 0,
    frameAt: () => ({ data }),
  };
}

async function expectedPackets(count: number): Promise<Uint8Array[]> {
  const stream = await qrWriter();
  const packets: Uint8Array[] = [];
  const iterator = stream.packets();
  for (let index = 0; index < count; index += 1) {
    const { value } = await iterator.next();
    if (value === undefined) throw new Error('writer produced no packet');
    packets.push(value);
  }
  return packets;
}

async function decodePackets(bytes: Uint8Array, expected: Uint8Array[]): Promise<void> {
  const decoded = decodeGif(bytes);
  expect(decoded.reader.numFrames()).toBe(expected.length);

  for (let index = 0; index < expected.length; index += 1) {
    const frame = decoded.frames[index];
    if (frame === undefined) throw new Error(`missing GIF frame ${index}`);
    const packet = await decoder.decode({
      data: frame.rgba,
      width: decoded.reader.width,
      height: decoded.reader.height,
    } as unknown as ImageData);
    expect(packet, `GIF frame ${index} did not decode`).not.toBeNull();
    expect(Array.from(packet as Uint8Array)).toEqual(Array.from(expected[index] as Uint8Array));
    expect(decodePacket(packet as Uint8Array)).not.toBeNull();
  }
}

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

  test('aborts before consuming an empty iterable', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(encodeGif(frames(), { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test('aborts when onProgress aborts the final frame', async () => {
    const controller = new AbortController();
    await expect(
      encodeGif(frames(black), {
        signal: controller.signal,
        onProgress: () => controller.abort(),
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

describe('encodeQrStreamGif', () => {
  test('encodes a QR stream with the default 1.75 × K frame count', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({ writer: stream, scale: 4, fps: 10 });
    expect(result.frameCount).toBe(Math.ceil(1.75 * stream.k));
  });

  test('durationSeconds derives frames from fps', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({ writer: stream, durationSeconds: 0.5, fps: 10 });
    expect(result.frameCount).toBe(5);
    expect(result.durationMs).toBe(500);
  });

  test('durationSeconds is a minimum at non-10-fps rates', async () => {
    const stream = await qrWriter();
    const at15 = await encodeQrStreamGif({ writer: stream, durationSeconds: 1, fps: 15 });
    expect(at15.frameCount).toBe(15);
    expect(at15.durationMs).toBe(1050);

    const at30 = await encodeQrStreamGif({ writer: stream, durationSeconds: 1, fps: 30 });
    expect(at30.frameCount).toBe(34);
    expect(at30.durationMs).toBe(1020);

    const at12 = await encodeQrStreamGif({ writer: stream, durationSeconds: 0.5, fps: 12 });
    expect(at12.frameCount).toBe(7);
    expect(at12.durationMs).toBe(560);
  }, 30_000);

  test('rejects frames and durationSeconds together', async () => {
    const stream = await qrWriter();
    await expect(encodeQrStreamGif({ writer: stream, frames: 5, durationSeconds: 0.5 })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  test('aligns 2 s art at 10 fps to 20-frame periods', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 25,
      fps: 10,
      art: artOf(97, 2, 2000),
    });
    expect(result.frameCount).toBe(40);
    expect(result.durationMs).toBe(4000);
    expect(result.artLoops).toBe(2);
    expect(result.alignedToArt).toBe(true);
  }, 30_000);

  test('aligns 2.55 s art to a 51-frame super-period', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 50,
      fps: 10,
      art: artOf(97, 2, 2550),
    });
    expect(result.frameCount).toBe(51);
    expect(result.artLoops).toBe(2);
    expect(result.alignedToArt).toBe(true);
  }, 30_000);

  test('aligns a 3-frame art period from the total duration', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 10,
      fps: 10,
      art: artOf(97, 3, 3000),
    });
    expect(result.frameCount).toBe(30);
    expect(result.artLoops).toBe(1);
    expect(result.alignedToArt).toBe(true);
  }, 30_000);

  test('extends to one whole art loop when art is longer than the request', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 15,
      fps: 10,
      art: artOf(97, 2, 2000),
    });
    expect(result.frameCount).toBe(20);
    expect(result.artLoops).toBe(1);
    expect(result.alignedToArt).toBe(true);
  }, 30_000);

  test('durationSeconds is a minimum when aligning', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      durationSeconds: 7,
      fps: 10,
      art: artOf(97, 2, 2000),
    });
    expect(result.frameCount).toBe(80);
    expect(result.durationMs).toBe(8000);
  }, 30_000);

  test('alignArtLoop false uses the exact count', async () => {
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 25,
      fps: 10,
      art: artOf(97, 2, 2000),
      alignArtLoop: false,
    });
    expect(result.frameCount).toBe(25);
    expect(result.artLoops).toBeNull();
    expect(result.alignedToArt).toBe(false);
  }, 30_000);

  test('static or zero-duration art does not extend the count', async () => {
    const stream = await qrWriter();
    const staticResult = await encodeQrStreamGif({
      writer: stream,
      frames: 25,
      fps: 10,
      art: artOf(97, 1, 1000),
    });
    expect(staticResult.frameCount).toBe(25);

    const zeroDuration = await encodeQrStreamGif({
      writer: stream,
      frames: 25,
      fps: 10,
      art: artOf(97, 2, 0),
    });
    expect(zeroDuration.frameCount).toBe(25);
  }, 30_000);

  test('refuses an aligned count over 10,000', async () => {
    const stream = await qrWriter();
    await expect(
      encodeQrStreamGif({
        writer: stream,
        frames: 9_999,
        fps: 10,
        art: artOf(97, 2, 3000),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  test('rejects invalid durationSeconds and frames', async () => {
    const stream = await qrWriter();
    for (const options of [
      { durationSeconds: 0 },
      { durationSeconds: -1 },
      { durationSeconds: Infinity },
      { frames: 0 },
      { frames: 10_001 },
    ]) {
      await expect(encodeQrStreamGif({ writer: stream, ...options })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
    }
  });

  test('rejects a maxFrames cap below the request', async () => {
    const stream = await qrWriter();
    await expect(encodeQrStreamGif({ writer: stream, frames: 25, maxFrames: 10 })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  test('decodes plain GIF frames back to packets', async () => {
    const expected = await expectedPackets(3);
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({ writer: stream, frames: 3, fps: 10, scale: 4 });
    await decodePackets(result.bytes, expected);
  });

  test('decodes art GIF frames at clamp 0.4', async () => {
    const expected = await expectedPackets(3);
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 3,
      fps: 10,
      scale: 4,
      art: gradientArt(97),
      artOptions: { maxDarkLuma: 0.4, duotone: true, keepFunctionPatternsBlack: true },
    });
    await decodePackets(result.bytes, expected);
  });

  test('decodes animated art GIF frames at clamp 0.6', async () => {
    const expected = await expectedPackets(3);
    const stream = await qrWriter();
    const result = await encodeQrStreamGif({
      writer: stream,
      frames: 3,
      fps: 10,
      scale: 4,
      art: artOf(97, 2, 200),
      alignArtLoop: false,
      artOptions: { maxDarkLuma: 0.6, duotone: true, keepFunctionPatternsBlack: true },
    });
    await decodePackets(result.bytes, expected);
  });
});
