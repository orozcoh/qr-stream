// @vitest-environment jsdom
import { act, createElement, createRef, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { QrStreamWriter } from '../src/core/writer.js';
import { QrStreamSender, type QrStreamExportSnapshot, type QrStreamSenderHandle } from '../src/react/QrStreamSender.js';

const h = vi.hoisted(() => ({
  writer: null as unknown,
  createGifArt: vi.fn(),
}));

vi.mock('../src/react/useQrStreamWriter', () => ({
  useQrStreamWriter: () => ({ writer: h.writer, error: null, pending: false }),
}));

vi.mock('../src/browser/gif.js', () => ({
  createGifArt: h.createGifArt,
}));

const fakeWriter = {
  k: 7,
  version: 25,
  preset: 'balanced',
  encrypted: false,
  meta: { filename: 'demo.json' },
} as unknown as QrStreamWriter;

const fakeArt = {
  size: 117,
  frameCount: 2,
  durationMs: 1000,
  animated: true,
  truncated: false,
  frameIndexAt: () => 0,
  frameAt: () => ({ data: new Uint8ClampedArray(117 * 117 * 4) }),
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.writer = null;
  h.createGifArt.mockReset();
  h.createGifArt.mockResolvedValue(fakeArt);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  document.querySelectorAll('style').forEach((node) => node.remove());
});

async function render(element: ReactElement): Promise<void> {
  await act(async () => {
    root.render(element);
  });
}

async function snapshotOf(ref: { current: QrStreamSenderHandle | null }): Promise<QrStreamExportSnapshot | null> {
  const holder: { value: QrStreamExportSnapshot | null } = { value: null };
  await act(async () => {
    holder.value = (await ref.current?.createExportSnapshot()) ?? null;
  });
  return holder.value;
}

test('returns null before a writer exists', async () => {
  const ref = createRef<QrStreamSenderHandle>();
  await render(createElement(QrStreamSender, { ref }));

  await act(async () => {
    await expect(ref.current?.createExportSnapshot()).resolves.toBeNull();
  });
});

test('snapshots the current writer, fps, and default settings', async () => {
  h.writer = fakeWriter;
  const ref = createRef<QrStreamSenderHandle>();
  await render(createElement(QrStreamSender, { ref }));

  const snapshot = await snapshotOf(ref);

  expect(snapshot).not.toBeNull();
  expect(snapshot?.writer).toBe(fakeWriter);
  expect(snapshot?.version).toBe(25);
  expect(snapshot?.preset).toBe('balanced');
  expect(snapshot?.fps).toBe(12);
  expect(snapshot?.filename).toBe('demo.json');
  expect(snapshot?.art).toBeNull();
  expect(snapshot?.settings).toEqual({
    clamp: 0.2,
    duotone: false,
    keepFunctionPatternsBlack: true,
  });
  expect(snapshot?.artOptions).toEqual({
    maxDarkLuma: 0.2,
    duotone: false,
    keepFunctionPatternsBlack: true,
  });
});

test('decodes selected art once and reuses the cache', async () => {
  h.writer = fakeWriter;
  const ref = createRef<QrStreamSenderHandle>();
  const gif = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/gif' });
  await render(createElement(QrStreamSender, { ref, art: { gif } }));

  const first = await snapshotOf(ref);
  const second = await snapshotOf(ref);

  expect(first?.art).toBe(fakeArt);
  expect(second?.art).toBe(fakeArt);
  expect(h.createGifArt).toHaveBeenCalledTimes(1);
  expect(h.createGifArt).toHaveBeenCalledWith(gif, expect.objectContaining({ size: 117 }));
});

test('reflects controlled art settings', async () => {
  h.writer = fakeWriter;
  const ref = createRef<QrStreamSenderHandle>();
  await render(
    createElement(QrStreamSender, {
      ref,
      art: {
        controls: false,
        settings: { clamp: 0.6, duotone: true, keepFunctionPatternsBlack: false },
      },
    }),
  );

  const snapshot = await snapshotOf(ref);

  expect(snapshot?.settings).toEqual({
    clamp: 0.6,
    duotone: true,
    keepFunctionPatternsBlack: false,
  });
  expect(snapshot?.artOptions).toEqual({
    maxDarkLuma: 0.6,
    duotone: true,
    keepFunctionPatternsBlack: false,
  });
});

test('rejects a pre-aborted snapshot request', async () => {
  h.writer = fakeWriter;
  const ref = createRef<QrStreamSenderHandle>();
  await render(createElement(QrStreamSender, { ref }));

  const controller = new AbortController();
  controller.abort();
  await act(async () => {
    await expect(ref.current!.createExportSnapshot({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
  expect(h.createGifArt).not.toHaveBeenCalled();
});
