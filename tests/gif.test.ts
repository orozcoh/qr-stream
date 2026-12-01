import { afterEach, describe, expect, test, vi } from 'vitest';
import { createGifArt } from '../src/browser/gif';
import { gifArtSupport } from '../src/browser/gif-support';
import { QrStreamError } from '../src/core/errors';

const SIZE = 21;

interface FakeImage {
  displayWidth: number;
  displayHeight: number;
  duration: number | null;
  close(): void;
}

interface FakeDecoder {
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number } | null;
  };
  decode(options: { frameIndex: number }): Promise<{ image: FakeImage }>;
  close(): void;
}

function installCanvas(): {
  context: {
    fillStyle: string;
    imageSmoothingEnabled: boolean;
    imageSmoothingQuality: string;
    fillRect: ReturnType<typeof vi.fn>;
    drawImage: ReturnType<typeof vi.fn>;
    getImageData: ReturnType<typeof vi.fn>;
  };
  closeCalls: ReturnType<typeof vi.fn>;
} {
  const context = {
    fillStyle: '',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4).fill(128),
      width,
      height,
    })),
  };
  const canvas = { width: 0, height: 0, getContext: () => context };
  vi.stubGlobal('document', { createElement: () => canvas });
  return { context, closeCalls: vi.fn() };
}

function installDecoder(
  frameCount: number,
  durations: readonly (number | null)[],
  failReady = false,
): { instances: FakeDecoder[] } {
  const instances: FakeDecoder[] = [];

  class FakeImageDecoder implements FakeDecoder {
    tracks: FakeDecoder['tracks'];
    readonly decode = vi.fn(async ({ frameIndex }: { frameIndex: number }) => ({
      image: {
        displayWidth: 64,
        displayHeight: 48,
        duration: durations[frameIndex] ?? null,
        close: vi.fn(),
      },
    }));
    readonly close = vi.fn();

    constructor() {
      this.tracks = {
        ready: failReady ? Promise.reject(new Error('bad gif')) : Promise.resolve(),
        selectedTrack: { frameCount },
      };
      instances.push(this);
    }
  }

  vi.stubGlobal('ImageDecoder', FakeImageDecoder);
  return { instances };
}

function installBitmap(): { bitmap: { width: number; height: number; close: ReturnType<typeof vi.fn> } } {
  const bitmap = { width: 64, height: 48, close: vi.fn() };
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => bitmap),
  );
  return { bitmap };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('gifArtSupport', () => {
  test('reports animated, static, and none', () => {
    installCanvas();
    installDecoder(1, [1000]);
    expect(gifArtSupport()).toBe('animated');

    vi.stubGlobal('ImageDecoder', undefined);
    installBitmap();
    expect(gifArtSupport()).toBe('static');

    vi.stubGlobal('createImageBitmap', undefined);
    expect(gifArtSupport()).toBe('none');
  });

  test('reports none without a document, even when ImageDecoder exists', () => {
    installDecoder(1, [1000]);
    vi.stubGlobal('document', undefined);

    expect(gifArtSupport()).toBe('none');
  });
});

describe('createGifArt', () => {
  const blob = new Blob([new Uint8Array([0x47, 0x49, 0x46])], { type: 'image/gif' });

  test('decodes all frames with ImageDecoder and loops by duration', async () => {
    installCanvas();
    const { instances } = installDecoder(2, [100_000, 200_000]);

    const art = await createGifArt(blob, { size: SIZE });

    expect(art.animated).toBe(true);
    expect(art.truncated).toBe(false);
    expect(art.frameCount).toBe(2);
    expect(art.durationMs).toBe(300);
    expect(art.frameDurationsMs).toEqual([100, 200]);
    expect(art.frameIndexAt(0)).toBe(0);
    expect(art.frameIndexAt(150)).toBe(1);
    expect(art.frameIndexAt(350)).toBe(0);
    expect(art.frameAt(0).data.length).toBe(SIZE * SIZE * 4);
    expect(() => art.frameAt(2)).toThrow(/out of range/);
    expect(instances[0]?.decode).toHaveBeenCalledTimes(2);
    expect(instances[0]?.close).toHaveBeenCalled();
  });

  test('loads a URL source and defaults a missing frame duration', async () => {
    installCanvas();
    installDecoder(1, [null]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob([new Uint8Array([1])], { type: 'image/gif' }))),
    );

    const art = await createGifArt('https://example.test/a.gif', { size: SIZE });

    expect(art.frameCount).toBe(1);
    expect(art.durationMs).toBe(100);
  });

  test('rejects an HTTP failure and a non-string source', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('no', { status: 404 })),
    );

    const httpError = await createGifArt('https://example.test/a.gif', { size: SIZE }).catch((cause: unknown) => cause);
    expect(httpError).toBeInstanceOf(QrStreamError);
    expect((httpError as QrStreamError).code).toBe('ART_LOAD_FAILED');

    await expect(createGifArt(42 as unknown as string, { size: SIZE })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  test('honours an aborted signal before decoding', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(createGifArt(blob, { size: SIZE, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test('rejects a GIF with no frames and a failing static bitmap', async () => {
    installCanvas();
    installDecoder(0, []);
    await expect(createGifArt(blob, { size: SIZE })).rejects.toMatchObject({
      code: 'ART_DECODE_FAILED',
    });

    vi.stubGlobal('ImageDecoder', undefined);
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => Promise.reject(new Error('bad bitmap'))),
    );
    await expect(createGifArt(blob, { size: SIZE })).rejects.toMatchObject({
      code: 'ART_DECODE_FAILED',
    });
  });

  test('honours maxFrames and reports truncation', async () => {
    installCanvas();
    installDecoder(3, [100_000, 100_000, 100_000]);

    const art = await createGifArt(blob, { size: SIZE, maxFrames: 1 });

    expect(art.frameCount).toBe(1);
    expect(art.truncated).toBe(true);
    expect(art.animated).toBe(true);
    expect(art.frameDurationsMs).toEqual([100]);
  });

  test('falls back to a static first frame without ImageDecoder', async () => {
    installCanvas();
    vi.stubGlobal('ImageDecoder', undefined);
    const { bitmap } = installBitmap();

    const art = await createGifArt(blob, { size: SIZE });

    expect(art.animated).toBe(false);
    expect(art.frameCount).toBe(1);
    expect(art.frameDurationsMs).toEqual([100]);
    expect(art.frameIndexAt(9999)).toBe(0);
    expect(art.frameAt(0).data.length).toBe(SIZE * SIZE * 4);
    expect(() => art.frameAt(1)).toThrow(/out of range/);
    expect(bitmap.close).toHaveBeenCalled();
  });

  test('falls back to static when ImageDecoder fails', async () => {
    installCanvas();
    installDecoder(1, [100_000], true);
    const { bitmap } = installBitmap();

    const art = await createGifArt(blob, { size: SIZE });

    expect(art.animated).toBe(false);
    expect(bitmap.close).toHaveBeenCalled();
  });

  test('rejects a source over the byte cap before decoding', async () => {
    installCanvas();
    installDecoder(1, [100_000]);

    const error = await createGifArt(blob, { size: SIZE, maxSourceBytes: 1 }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(QrStreamError);
    expect((error as QrStreamError).code).toBe('ART_LOAD_FAILED');
  });

  test('rejects when neither decoder exists', async () => {
    installCanvas();
    vi.stubGlobal('ImageDecoder', undefined);
    vi.stubGlobal('createImageBitmap', undefined);

    const error = await createGifArt(blob, { size: SIZE }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(QrStreamError);
    expect((error as QrStreamError).code).toBe('UNSUPPORTED_RUNTIME');
  });

  test('validates size, frames, and source limits', async () => {
    await expect(createGifArt(blob, { size: 20 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(createGifArt(blob, { size: SIZE, maxFrames: 0 })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    await expect(createGifArt(blob, { size: SIZE, maxSourceBytes: 0 })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });
});
