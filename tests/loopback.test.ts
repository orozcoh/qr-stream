import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, test, beforeAll, afterAll, vi } from 'vitest';
import type { FrameDecoder } from '../src/browser/decoder';
import { createZXingDecoder } from '../src/browser/decoders/zxing';
import { decodePacket } from '../src/core/packet';
import { PRESETS, type PresetName } from '../src/core/types';
import { createQrStreamWriter } from '../src/core/writer';
import { matrixToArtRGBA } from '../src/qr/art';
import { packetToMatrix } from '../src/qr/matrix';
import { matrixToRGBA } from '../src/qr/raster';

const require = createRequire(import.meta.url);
const wasmUrl = 'https://test.invalid/zxing_reader.wasm';

let decoder: FrameDecoder;

beforeAll(async () => {
  // `wasmUrl` is required and has no CDN fallback, so serve the packaged wasm
  // locally instead of fetching. Under Node the Emscripten loader reads the
  // module through `fetch`, which this stub satisfies.
  const wasmBinary = readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
  vi.stubGlobal('fetch', async () => new Response(wasmBinary, { headers: { 'content-type': 'application/wasm' } }));
  decoder = await createZXingDecoder({ wasmUrl });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

async function decode(image: { data: Uint8ClampedArray; width: number; height: number }) {
  const bytes = await decoder.decode(image as unknown as ImageData);
  return bytes === null ? [] : [bytes];
}

describe('render / decode loopback', () => {
  test('a real packet survives rasterising and decoding at every preset', async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ hello: 'world', items: Array.from({ length: 40 }, (_, i) => i) }),
    );

    for (const preset of Object.keys(PRESETS) as PresetName[]) {
      const writer = await createQrStreamWriter(payload, { filename: 'loop.json', preset });
      const iterator = writer.packets();
      const { value: packet } = await iterator.next();
      if (packet === undefined) throw new Error('writer produced no packet');

      const matrix = packetToMatrix(packet, PRESETS[preset].version);
      const image = matrixToRGBA(matrix, 4);
      const decoded = await decode(image);

      expect(decoded.length, `preset ${preset} produced no decodable code`).toBeGreaterThan(0);
      expect(Array.from(decoded[0] as Uint8Array)).toEqual(Array.from(packet));
      expect(decodePacket(decoded[0] as Uint8Array)).not.toBeNull();

      await iterator.return(undefined);
    }
  }, 30_000);

  test('a wire 2 frame survives rasterising and decoding', async () => {
    const writer = await createQrStreamWriter(new TextEncoder().encode('{"frameText":true}'), {
      filename: 'text.json',
      preset: 'fast',
      frameText: 'QR Stream transfer — open the app',
    });
    const iterator = writer.packets();
    const { value: packet } = await iterator.next();
    if (packet === undefined) throw new Error('writer produced no packet');

    const matrix = packetToMatrix(packet, writer.version);
    const decoded = await decode(matrixToRGBA(matrix, 4));

    expect(decoded.length).toBeGreaterThan(0);
    expect(Array.from(decoded[0] as Uint8Array)).toEqual(Array.from(packet));
    const parsed = decodePacket(decoded[0] as Uint8Array);
    expect(parsed?.version).toBe(2);
    expect(new TextDecoder().decode(parsed?.frameText)).toBe(writer.frameText);

    await iterator.return(undefined);
  }, 30_000);

  test('a maximum-capacity frame still decodes', async () => {
    const writer = await createQrStreamWriter(new Uint8Array(250 * 1024), {
      filename: 'full.json',
      preset: 'fast',
    });
    const { value: packet } = await writer.packets().next();
    if (packet === undefined) throw new Error('no packet');

    const matrix = packetToMatrix(packet, 20);
    const decoded = await decode(matrixToRGBA(matrix, 3));
    expect(Array.from(decoded[0] as Uint8Array)).toEqual(Array.from(packet));
  }, 30_000);

  test('every source symbol in a real stream decodes', async () => {
    const payload = new TextEncoder().encode('{"stream":true,"n":12345,"note":"loopback"}');
    const writer = await createQrStreamWriter(payload, { filename: 's.json', preset: 'balanced' });

    let checked = 0;
    for await (const packet of writer.packets()) {
      const matrix = packetToMatrix(packet, 25);
      const decoded = await decode(matrixToRGBA(matrix, 3));
      expect(Array.from(decoded[0] as Uint8Array)).toEqual(Array.from(packet));
      checked += 1;
      if (checked >= Math.min(writer.k, 3)) break;
    }
    expect(checked).toBeGreaterThan(0);
  }, 30_000);

  test('a fractional scale is refused', () => {
    const matrix = { version: 20, size: 97, get: () => false };
    expect(() => matrixToRGBA(matrix, 2.5)).toThrow(expect.objectContaining({ code: 'INVALID_SCALE' }));
  });

  test('a styled packet survives rasterising and decoding at 60% clamp + duotone', async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ styled: true, items: Array.from({ length: 30 }, (_, i) => i) }),
    );

    for (const preset of ['fast', 'extreme'] as const) {
      const writer = await createQrStreamWriter(payload, { filename: 'art.json', preset });
      const iterator = writer.packets();
      const { value: packet } = await iterator.next();
      if (packet === undefined) throw new Error('writer produced no packet');

      const matrix = packetToMatrix(packet, PRESETS[preset].version);
      const size = matrix.size;
      const data = new Uint8ClampedArray(size * size * 4);

      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const offset = (y * size + x) * 4;
          data[offset] = (x * 255) / size;
          data[offset + 1] = (y * 255) / size;
          data[offset + 2] = ((x + y) * 255) / (size * 2);
          data[offset + 3] = 255;
        }
      }

      const image = matrixToArtRGBA(
        matrix,
        4,
        { data },
        {
          maxDarkLuma: 0.6,
          duotone: true,
          keepFunctionPatternsBlack: true,
        },
      );
      const decoded = await decode(image);

      expect(decoded.length, `styled preset ${preset} produced no decodable code`).toBeGreaterThan(0);
      expect(Array.from(decoded[0] as Uint8Array)).toEqual(Array.from(packet));
      expect(decodePacket(decoded[0] as Uint8Array)).not.toBeNull();

      await iterator.return(undefined);
    }
  }, 30_000);
});
