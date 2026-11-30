import { describe, expect, test } from 'vitest';
import { createQrStreamWriter } from '../src/core/writer.js';
import type { ArtSource } from '../src/qr/art.js';
import { createQrStreamFrames } from '../src/qr/frames.js';
import { packetToMatrix } from '../src/qr/matrix.js';
import { matrixToRGBA } from '../src/qr/raster.js';

const encoder = new TextEncoder();

async function writer(payload = '{"gif":true}') {
  return createQrStreamWriter(encoder.encode(payload), {
    filename: 'a.json',
    preset: 'fast',
    sessionId: 12345,
  });
}

function artOf(size: number): ArtSource {
  const red = new Uint8ClampedArray(size * size * 4);
  const blue = new Uint8ClampedArray(size * size * 4);
  for (let index = 0; index < size * size; index += 1) {
    red[index * 4] = 255;
    red[index * 4 + 3] = 255;
    blue[index * 4 + 2] = 255;
    blue[index * 4 + 3] = 255;
  }

  return {
    size,
    frameCount: 2,
    durationMs: 1000,
    frameIndexAt: (elapsedMs) => Math.floor(elapsedMs / 500) % 2,
    frameAt: (index) => {
      if (index !== 0 && index !== 1) throw new Error(`unexpected art frame ${index}`);
      return { data: index === 0 ? red : blue };
    },
  };
}

function pixel(
  image: { data: Uint8ClampedArray; width: number },
  x: number,
  y: number,
  scale = 1,
  quietZone = 4,
): [number, number, number, number] {
  const offset = ((y + quietZone) * scale * image.width + (x + quietZone) * scale) * 4;
  return [
    image.data[offset] as number,
    image.data[offset + 1] as number,
    image.data[offset + 2] as number,
    image.data[offset + 3] as number,
  ];
}

describe('createQrStreamFrames', () => {
  test('yields exactly the requested frames in symbol order', async () => {
    const stream = await writer();
    const frames = [];
    for await (const frame of createQrStreamFrames({ writer: stream, frames: 3, scale: 2 })) {
      frames.push(frame);
    }

    expect(frames.map((frame) => frame.symbolIdx)).toEqual([0, 1, 2]);
    expect(frames.map((frame) => frame.elapsedMs)).toEqual([0, 100, 200]);
    expect(frames.every((frame) => frame.delayMs === 100)).toBe(true);
    expect(frames[0]?.image.width).toBe((97 + 8) * 2);
  });

  test('paints the same pixels as matrixToRGBA for the first packet', async () => {
    const first = await writer();
    const second = await writer();
    const { value: packet } = await second.packets().next();
    if (packet === undefined) throw new Error('writer produced no packet');

    const expected = matrixToRGBA(packetToMatrix(packet, second.version), 2, { quietZone: 4 });
    const { value: frame } = await createQrStreamFrames({ writer: first, frames: 1, scale: 2 }).next();
    if (frame === undefined) throw new Error('generator produced no frame');

    expect(Array.from(frame.image.data)).toEqual(Array.from(expected.data));
  });

  test('quantizes the delay to GIF centiseconds', async () => {
    for (const [fps, expected] of [
      [10, 100],
      [12, 80],
      [15, 70],
      [30, 30],
    ] as const) {
      const stream = await writer();
      const { value: frame } = await createQrStreamFrames({ writer: stream, frames: 1, fps }).next();
      expect(frame?.delayMs).toBe(expected);
    }
  });

  test('defaults to 1.75 × K frames', async () => {
    const stream = await writer();
    let count = 0;
    for await (const frame of createQrStreamFrames({ writer: stream })) {
      void frame;
      count += 1;
    }
    expect(count).toBe(Math.ceil(1.75 * stream.k));
  });

  test('samples animated art at the elapsed time', async () => {
    const stream = await writer();
    const art = artOf(97);
    const frames = [];
    for await (const frame of createQrStreamFrames({
      writer: stream,
      frames: 12,
      fps: 10,
      art,
      artOptions: { maxDarkLuma: 1, duotone: true, keepFunctionPatternsBlack: false },
    })) {
      frames.push(frame);
    }

    const first = frames[0];
    const blue = frames[5];
    if (first === undefined || blue === undefined) throw new Error('missing frames');
    expect(pixel(first.image, 0, 0, 4)[0]).toBeGreaterThan(pixel(first.image, 0, 0, 4)[2]);
    expect(pixel(blue.image, 0, 0, 4)[2]).toBeGreaterThan(pixel(blue.image, 0, 0, 4)[0]);
  });

  test('rejects an art source with the wrong size', async () => {
    const stream = await writer();
    const iterator = createQrStreamFrames({ writer: stream, frames: 1, art: artOf(21) });
    await expect(iterator.next()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  test('rejects out-of-range options before iterating', async () => {
    const stream = await writer();
    const invalid = [
      { frames: 0 },
      { frames: 10_001 },
      { scale: 0 },
      { scale: 9 },
      { quietZone: 17 },
      { fps: 0 },
      { fps: 31 },
    ];

    for (const options of invalid) {
      const iterator = createQrStreamFrames({ writer: stream, frames: 1, ...options });
      await expect(iterator.next()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
  });

  test('aborts before the first frame', async () => {
    const stream = await writer();
    const controller = new AbortController();
    controller.abort();
    const iterator = createQrStreamFrames({ writer: stream, frames: 1, signal: controller.signal });
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('aborts between frames', async () => {
    const stream = await writer();
    const controller = new AbortController();
    const iterator = createQrStreamFrames({ writer: stream, frames: 3, signal: controller.signal });
    await iterator.next();
    await iterator.next();
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' });
  });
});
