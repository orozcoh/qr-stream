/**
 * SPIKE — GIF-coloured QR modules.
 *
 * Throwaway page, not a library API. The packet stream, version and timing are
 * the real ones; only the module paint is replaced. Three ways to read the GIF:
 *
 *   1. Mosaic  — one GIF frame per packet, sampled spatially into the modules.
 *   2. Smooth  — the matrix holds while the GIF plays at its own frame rate.
 *   3. Palette — each GIF frame's dominant colours tint the whole grid.
 *
 * The only hard rule is luminance: dark modules are clamped below a threshold
 * so the receiver's binarizer still sees a code. Hue survives; brightness does
 * not. Light modules stay white unless duotone is on, and the quiet zone is
 * always white.
 */

import { estimateTransferSeconds, quantizeFps } from '../../src/browser.ts';
import { PRESETS, createQrStreamWriter, type PresetName, type QrStreamWriter } from '../../src/index.ts';
import { packetToMatrix, type QrMatrix } from '../../src/qr.ts';

const QUIET_ZONE = 4;
const MAX_GIF_FRAMES = 360;
const QUEUE_CAP = 3;
const DEFAULT_FRAME_MS = 100;
const MIN_FRAME_MS = 20;
const MIN_LIGHT_LUMA = 0.85 * 255;

type Mode = 1 | 2 | 3;
type Rgb = [number, number, number];
type Quadrants = [Rgb, Rgb, Rgb, Rgb];

interface GifFrame {
  /** Module-resolution RGBA, one pixel per module. */
  data: Uint8ClampedArray;
  durationMs: number;
}

interface Palette {
  quadrants: Quadrants;
}

interface ImageDecoderLike {
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number } | null;
  };
  decode(options: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  close(): void;
}

const $ = <T extends Element>(selector: string): T => {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`missing ${selector}`);
  return element as T;
};

const els = {
  tabs: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mode]')),
  modeNote: $('#mode-note') as HTMLParagraphElement,
  inputs: $('#inputs') as HTMLFieldSetElement,
  json: $('#json') as HTMLInputElement,
  gif: $('#gif') as HTMLInputElement,
  sample: $('#sample') as HTMLButtonElement,
  clearGif: $('#clear-gif') as HTMLButtonElement,
  preset: $('#preset') as HTMLSelectElement,
  fps: $('#fps') as HTMLSelectElement,
  hold: $('#hold') as HTMLSelectElement,
  shape: $('#shape') as HTMLSelectElement,
  clamp: $('#clamp') as HTMLInputElement,
  clampLabel: $('#clamp-label') as HTMLOutputElement,
  clampRisk: $('#clamp-risk') as HTMLSpanElement,
  duotone: $('#duotone') as HTMLInputElement,
  functionBlack: $('#function-black') as HTMLInputElement,
  start: $('#start') as HTMLButtonElement,
  stop: $('#stop') as HTMLButtonElement,
  status: $('#status') as HTMLParagraphElement,
  stats: $('#stats') as HTMLParagraphElement,
  stage: $('.stage__inner') as HTMLDivElement,
  canvas: $('#qr') as HTMLCanvasElement,
};

const MODE_NOTES: Record<Mode, string> = {
  1: 'Mosaic — every packet advances the GIF by one frame, sampled spatially into the modules. The code is the animation.',
  2: 'Smooth — the QR pattern holds for its packet while the GIF plays at its own frame durations. Data static, colour alive.',
  3: 'Palette — four dominant colours per GIF frame tint the grid as a moving gradient. No image mapping; the code breathes with the GIF.',
};

let mode: Mode = 1;
let gifFile: File | null = null;
let jsonName = 'sample.json';
let jsonBytes: Uint8Array | null = null;

let writer: QrStreamWriter | null = null;
let version = 0;
let fps = 15;
let frameHold = 2;
let holdRemaining = 0;
let queue: Uint8Array[] = [];
let iterator: AsyncGenerator<Uint8Array> | null = null;
let preparing = false;
let exhausted = false;
let currentMatrix: QrMatrix | null = null;

let frames: GifFrame[] = [];
let palettes: Palette[] = [];
let packetGifIndex = -1;
let animIndex = 0;
let animElapsed = 0;
let painted = 0;

let running = false;
let raf = 0;
let lastTime = 0;
let accumulator = 0;
let dirty = false;

let maskCache: { matrix: QrMatrix; scale: number; path: Path2D } | null = null;

const moduleCanvas = document.createElement('canvas');
const moduleContext = moduleCanvas.getContext('2d', { willReadFrequently: true });

const dotCanvas = document.createElement('canvas');
const dotContext = dotCanvas.getContext('2d');

function setStatus(message: string, isError = false): void {
  els.status.textContent = message;
  els.status.dataset.error = isError ? 'true' : 'false';
}

function note(message: string): void {
  setStatus(message);
}

function activeFrameIndex(): number {
  return mode === 1 ? packetGifIndex : animIndex;
}

function setMode(next: Mode): void {
  mode = next;
  for (const tab of els.tabs) {
    const active = Number(tab.dataset.mode) === next;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  els.modeNote.textContent = MODE_NOTES[next];
  dirty = true;
}

function syncShapeControls(): void {
  const dots = els.shape.value === 'dot';
  els.duotone.disabled = dots;
  if (dots) els.duotone.checked = false;
  maskCache = null;
  dirty = true;
}

function makeSampleBytes(): Uint8Array {
  const items = Array.from({ length: 600 }, (_, index) => ({
    id: index,
    label: `item-${index}`,
    active: index % 3 === 0,
    nested: { score: (index * 7919) % 1000, tags: ['spike', 'qr', `tag-${index % 11}`] },
  }));
  return new TextEncoder().encode(
    JSON.stringify({ kind: 'qr-stream-gif-spike', generated: new Date().toISOString(), items }, null, 2),
  );
}

function syntheticFrames(size: number): GifFrame[] {
  const count = 60;
  const out: GifFrame[] = [];

  for (let frame = 0; frame < count; frame += 1) {
    const data = new Uint8ClampedArray(size * size * 4);
    const t = (frame / count) * Math.PI * 2;

    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const offset = (y * size + x) * 4;
        const wave = Math.sin(x / 6 + t) + Math.sin(y / 8 - t * 1.3) + Math.sin((x + y) / 11 + t * 0.6);
        data[offset] = 128 + 100 * Math.sin(wave);
        data[offset + 1] = 128 + 100 * Math.sin(wave + 2.1);
        data[offset + 2] = 128 + 100 * Math.sin(wave + 4.2);
        data[offset + 3] = 255;
      }
    }

    out.push({ data, durationMs: 80 });
  }

  return out;
}

async function decodeGif(file: File, size: number): Promise<GifFrame[]> {
  const ImageDecoderCtor = (
    globalThis as {
      ImageDecoder?: new (init: { data: Uint8Array; type: string }) => ImageDecoderLike;
    }
  ).ImageDecoder;

  if (ImageDecoderCtor === undefined) {
    throw new Error(
      'ImageDecoder is unavailable in this browser. Use Chrome/Edge or Safari 17.4+, or use the synthetic animation.',
    );
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const decoder = new ImageDecoderCtor({ data, type: 'image/gif' });

  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    const total = track?.frameCount ?? 1;
    const count = Math.max(1, Math.min(total, MAX_GIF_FRAMES));

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('2d context unavailable');

    const out: GifFrame[] = [];

    for (let index = 0; index < count; index += 1) {
      const { image } = await decoder.decode({ frameIndex: index });

      // Centre-crop the GIF to a square so the module grid sees the whole
      // picture instead of a stretched one.
      const width = image.displayWidth;
      const height = image.displayHeight;
      const side = Math.min(width, height);
      const sx = (width - side) / 2;
      const sy = (height - side) / 2;

      context.clearRect(0, 0, size, size);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, sx, sy, side, side, 0, 0, size, size);

      const pixels = context.getImageData(0, 0, size, size).data;
      const durationMs = image.duration !== null && image.duration > 0 ? image.duration / 1000 : DEFAULT_FRAME_MS;

      out.push({ data: pixels, durationMs: Math.max(MIN_FRAME_MS, durationMs) });
      image.close();

      if (index % 12 === 0) note(`Decoding GIF… ${index + 1}/${count}`);
    }

    if (total > MAX_GIF_FRAMES) {
      note(`GIF has ${total} frames; using the first ${MAX_GIF_FRAMES}. The stream loops them.`);
    }

    return out;
  } finally {
    decoder.close();
  }
}

function makePalette(frame: GifFrame, size: number): Palette {
  const sums: number[][] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];

  for (let y = 0; y < size; y += 1) {
    const row = y < size / 2 ? 0 : 2;
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      const quadrant = sums[row + (x < size / 2 ? 0 : 1)];
      if (quadrant === undefined) continue;
      quadrant[0] = (quadrant[0] ?? 0) + (frame.data[offset] ?? 0);
      quadrant[1] = (quadrant[1] ?? 0) + (frame.data[offset + 1] ?? 0);
      quadrant[2] = (quadrant[2] ?? 0) + (frame.data[offset + 2] ?? 0);
      quadrant[3] = (quadrant[3] ?? 0) + 1;
    }
  }

  const quadrants = sums.map(([red = 0, green = 0, blue = 0, count = 1]) => {
    const divisor = count === 0 ? 1 : count;
    return [red / divisor, green / divisor, blue / divisor] as Rgb;
  }) as Quadrants;

  return { quadrants };
}

function buildModuleImage(matrix: QrMatrix): ImageData {
  const size = matrix.size;
  const image = new ImageData(size, size);
  const out = image.data;
  const index = Math.min(Math.max(activeFrameIndex(), 0), frames.length - 1);
  const frame = frames[index];
  if (frame === undefined) return image;

  const source = frame.data;
  const maxDark = (Number(els.clamp.value) / 100) * 255;
  const duotoneOn = els.duotone.checked && els.shape.value === 'square';
  const keepFunctionBlack = els.functionBlack.checked;
  const quad = mode === 3 ? palettes[index]?.quadrants : undefined;
  const last = Math.max(1, size - 1);

  for (let y = 0; y < size; y += 1) {
    const fy = y / last;

    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      let red: number;
      let green: number;
      let blue: number;

      if (quad !== undefined) {
        const fx = x / last;
        const topLeft = quad[0];
        const topRight = quad[1];
        const bottomLeft = quad[2];
        const bottomRight = quad[3];

        const topRed = topLeft[0] + (topRight[0] - topLeft[0]) * fx;
        const topGreen = topLeft[1] + (topRight[1] - topLeft[1]) * fx;
        const topBlue = topLeft[2] + (topRight[2] - topLeft[2]) * fx;
        const bottomRed = bottomLeft[0] + (bottomRight[0] - bottomLeft[0]) * fx;
        const bottomGreen = bottomLeft[1] + (bottomRight[1] - bottomLeft[1]) * fx;
        const bottomBlue = bottomLeft[2] + (bottomRight[2] - bottomLeft[2]) * fx;

        red = topRed + (bottomRed - topRed) * fy;
        green = topGreen + (bottomGreen - topGreen) * fy;
        blue = topBlue + (bottomBlue - topBlue) * fy;
      } else {
        red = source[offset] ?? 255;
        green = source[offset + 1] ?? 255;
        blue = source[offset + 2] ?? 255;
      }

      const isFunctionPattern = keepFunctionBlack && (isFinderBlock(x, y, size) || isTimingModule(x, y, size));

      if (matrix.get(x, y)) {
        if (isFunctionPattern) {
          red = 0;
          green = 0;
          blue = 0;
        } else {
          const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          if (luma > maxDark && luma > 0) {
            const scale = maxDark / luma;
            red *= scale;
            green *= scale;
            blue *= scale;
          }
        }
      } else if (isFunctionPattern) {
        red = 255;
        green = 255;
        blue = 255;
      } else if (duotoneOn) {
        const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        if (luma < MIN_LIGHT_LUMA) {
          const mix = (MIN_LIGHT_LUMA - luma) / Math.max(1, 255 - luma);
          red += (255 - red) * mix;
          green += (255 - green) * mix;
          blue += (255 - blue) * mix;
        }
      } else {
        red = 255;
        green = 255;
        blue = 255;
      }

      out[offset] = red;
      out[offset + 1] = green;
      out[offset + 2] = blue;
      out[offset + 3] = 255;
    }
  }

  return image;
}

function isFinderModule(x: number, y: number, size: number): boolean {
  const near = 7;
  return (x < near && y < near) || (x >= size - near && y < near) || (x < near && y >= size - near);
}

/** Finder plus its one-module separator: an 8×8 corner block. */
function isFinderBlock(x: number, y: number, size: number): boolean {
  const near = 8;
  return (x < near && y < near) || (x >= size - near && y < near) || (x < near && y >= size - near);
}

/** Timing row 6 and column 6, between the finder separators. */
function isTimingModule(x: number, y: number, size: number): boolean {
  const first = 8;
  const last = size - 9;
  return (y === 6 && x >= first && x <= last) || (x === 6 && y >= first && y <= last);
}

function dotMask(matrix: QrMatrix, scale: number): Path2D {
  if (maskCache !== null && maskCache.matrix === matrix && maskCache.scale === scale) {
    return maskCache.path;
  }

  const path = new Path2D();
  const size = matrix.size;
  const radius = scale * 0.42;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!matrix.get(x, y)) continue;

      if (isFinderModule(x, y, size)) {
        path.rect(x * scale, y * scale, scale, scale);
      } else {
        const cx = (x + 0.5) * scale;
        const cy = (y + 0.5) * scale;
        path.moveTo(cx + radius, cy);
        path.arc(cx, cy, radius, 0, Math.PI * 2);
      }
    }
  }

  maskCache = { matrix, scale, path };
  return path;
}

function paint(): void {
  const matrix = currentMatrix;
  if (matrix === null || frames.length === 0) return;
  if (moduleContext === null || dotContext === null) return;

  const size = matrix.size;
  const grid = size + QUIET_ZONE * 2;
  const bounds = els.stage.getBoundingClientRect();
  const cssSide = Math.max(80, Math.min(bounds.width, bounds.height));
  const ratio = window.devicePixelRatio || 1;
  const scale = Math.max(1, Math.floor((cssSide * ratio) / grid));
  const pixels = grid * scale;

  if (els.canvas.width !== pixels || els.canvas.height !== pixels) {
    els.canvas.width = pixels;
    els.canvas.height = pixels;
  }
  els.canvas.style.width = `${pixels / ratio}px`;
  els.canvas.style.height = `${pixels / ratio}px`;

  const context = els.canvas.getContext('2d');
  if (context === null) return;

  context.imageSmoothingEnabled = false;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, pixels, pixels);

  const image = buildModuleImage(matrix);

  if (moduleCanvas.width !== size || moduleCanvas.height !== size) {
    moduleCanvas.width = size;
    moduleCanvas.height = size;
  }
  moduleContext.putImageData(image, 0, 0);

  const area = size * scale;
  const origin = QUIET_ZONE * scale;

  if (els.shape.value === 'square') {
    context.drawImage(moduleCanvas, 0, 0, size, size, origin, origin, area, area);
  } else {
    if (dotCanvas.width !== area || dotCanvas.height !== area) {
      dotCanvas.width = area;
      dotCanvas.height = area;
    }

    dotContext.imageSmoothingEnabled = false;
    dotContext.clearRect(0, 0, area, area);
    dotContext.globalCompositeOperation = 'source-over';
    dotContext.drawImage(moduleCanvas, 0, 0, size, size, 0, 0, area, area);
    dotContext.globalCompositeOperation = 'destination-in';
    dotContext.fillStyle = '#ffffff';
    dotContext.fill(dotMask(matrix, scale));
    dotContext.globalCompositeOperation = 'source-over';

    context.drawImage(dotCanvas, origin, origin);
  }
}

function updateStats(): void {
  if (!running) return;
  const index = Math.min(Math.max(activeFrameIndex(), 0), Math.max(0, frames.length - 1));
  const pacing = mode === 1 ? 'packet-paced' : 'GIF-paced';
  const uniquePerSecond = (fps / frameHold).toFixed(1);
  els.stats.textContent = `${painted} unique packets · ${frameHold}× hold (${uniquePerSecond}/s) · gif ${index + 1}/${frames.length} · ${pacing}`;
}

async function prepare(): Promise<void> {
  if (iterator === null || preparing || exhausted) return;
  preparing = true;

  try {
    while (queue.length < QUEUE_CAP) {
      const { value, done } = await iterator.next();
      if (done) {
        exhausted = true;
        break;
      }
      queue.push(value);
    }
  } catch (error) {
    exhausted = true;
    console.warn('packet iterator failed', error);
  } finally {
    preparing = false;
  }
}

function advancePacket(): boolean {
  const packet = queue.shift();
  void prepare();
  if (packet === undefined) return false;

  try {
    currentMatrix = packetToMatrix(packet, version);
  } catch (error) {
    console.warn('bad packet', error);
    return false;
  }

  painted += 1;
  if (mode === 1) {
    packetGifIndex = (packetGifIndex + 1) % Math.max(1, frames.length);
  }
  return true;
}

function tick(time: number): void {
  if (!running) return;
  raf = requestAnimationFrame(tick);

  if (lastTime === 0) lastTime = time;
  const delta = Math.min(250, time - lastTime);
  lastTime = time;

  accumulator += delta;
  const interval = 1000 / fps;
  let packetAdvanced = false;

  while (accumulator >= interval) {
    accumulator -= interval;

    if (holdRemaining > 0) {
      holdRemaining -= 1;
      continue;
    }

    if (advancePacket()) {
      packetAdvanced = true;
      holdRemaining = Math.max(0, frameHold - 1);
    }
  }

  if (mode !== 1 && frames.length > 1) {
    animElapsed += delta;
    let steps = 0;

    while (steps < 240) {
      const duration = frames[animIndex]?.durationMs ?? DEFAULT_FRAME_MS;
      if (animElapsed < duration) break;
      animElapsed -= duration;
      animIndex = (animIndex + 1) % frames.length;
      steps += 1;
    }

    if (steps > 0) dirty = true;
  }

  if (packetAdvanced) dirty = true;
  if (!dirty) return;

  dirty = false;
  try {
    paint();
    updateStats();
  } catch (error) {
    console.error(error);
  }
}

async function start(): Promise<void> {
  if (running) return;

  els.start.disabled = true;
  const payload = jsonBytes ?? makeSampleBytes();
  if (jsonBytes === null) jsonName = 'sample.json';

  try {
    note('Preparing writer…');
    const preset = els.preset.value as PresetName;
    const created = await createQrStreamWriter(payload, { filename: jsonName, preset });
    writer = created;
    version = created.version;

    const requestedFps = Number(els.fps.value) || PRESETS[preset].fps;
    fps = quantizeFps(requestedFps, 60);
    frameHold = Math.max(1, Math.min(4, Number(els.hold.value) || 1));

    note('Building animation…');
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    if (gifFile !== null) {
      try {
        frames = await decodeGif(gifFile, version * 4 + 17);
      } catch (error) {
        console.warn(error);
        frames = syntheticFrames(version * 4 + 17);
        note(
          `${error instanceof Error ? error.message : String(error)} Falling back to the synthetic animation.`,
          true,
        );
      }
    } else {
      frames = syntheticFrames(version * 4 + 17);
    }

    palettes = frames.map((frame) => makePalette(frame, version * 4 + 17));

    queue = [];
    iterator = writer.packets();
    preparing = false;
    exhausted = false;
    currentMatrix = null;
    packetGifIndex = -1;
    animIndex = 0;
    animElapsed = 0;
    holdRemaining = 0;
    painted = 0;
    maskCache = null;
    lastTime = 0;
    accumulator = 0;
    dirty = false;

    await prepare();

    running = true;
    els.inputs.disabled = true;
    els.start.disabled = true;
    els.stop.disabled = false;

    const moduleSize = version * 4 + 17;
    const seconds = estimateTransferSeconds(writer.k, fps) * frameHold;
    const uniquePerSecond = (fps / frameHold).toFixed(1);
    note(
      `Streaming ${writer.k} source blocks · ${moduleSize}×${moduleSize} modules · ~${seconds}s at ${fps} fps with ${frameHold}× hold (${uniquePerSecond} unique/s) · ${frames.length} GIF frames.`,
    );

    raf = requestAnimationFrame(tick);
  } catch (error) {
    console.error(error);
    setStatus(error instanceof Error ? error.message : String(error), true);
    els.start.disabled = false;
    els.inputs.disabled = false;
    running = false;
  }
}

function stop(): void {
  running = false;
  cancelAnimationFrame(raf);
  raf = 0;
  void iterator?.return(undefined);
  iterator = null;
  queue = [];
  currentMatrix = null;

  const context = els.canvas.getContext('2d');
  context?.clearRect(0, 0, els.canvas.width, els.canvas.height);

  els.stop.disabled = true;
  els.start.disabled = false;
  els.inputs.disabled = false;
  els.stats.textContent = `${painted} unique packets · ${frameHold}× hold · stopped`;
  note('Stopped. The canvas is cleared, as in the real sender.');
}

els.tabs.forEach((tab) => {
  tab.addEventListener('click', () => setMode(Number(tab.dataset.mode) as Mode));
});

els.json.addEventListener('change', async () => {
  const file = els.json.files?.[0];
  if (file === undefined) return;

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    jsonBytes = bytes;
    jsonName = file.name;
    note(`Payload: ${file.name} · ${bytes.length.toLocaleString()} bytes.`);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});

els.gif.addEventListener('change', () => {
  const file = els.gif.files?.[0];
  if (file === undefined) return;
  gifFile = file;
  note(`GIF: ${file.name} · ${(file.size / 1024).toFixed(0)} KB. Decoded when you Start.`);
});

els.sample.addEventListener('click', () => {
  jsonBytes = makeSampleBytes();
  jsonName = 'sample.json';
  els.json.value = '';
  note(`Sample payload ready · ${jsonBytes.length.toLocaleString()} bytes.`);
});

els.clearGif.addEventListener('click', () => {
  gifFile = null;
  els.gif.value = '';
  note('GIF cleared. Start uses the synthetic animation.');
});

els.preset.addEventListener('change', () => {
  const preset = PRESETS[els.preset.value as PresetName];
  els.fps.value = String(preset.fps);
});

els.fps.addEventListener('change', () => {
  fps = quantizeFps(Number(els.fps.value) || 12, 60);
  accumulator = 0;
});

els.hold.addEventListener('change', () => {
  frameHold = Math.max(1, Math.min(4, Number(els.hold.value) || 1));
  holdRemaining = 0;
  dirty = true;
});

els.shape.addEventListener('change', syncShapeControls);

els.clamp.addEventListener('input', () => {
  els.clampLabel.value = `${els.clamp.value}%`;
  els.clampRisk.hidden = Number(els.clamp.value) <= 40;
  dirty = true;
});

els.duotone.addEventListener('change', () => {
  dirty = true;
});

els.functionBlack.addEventListener('change', () => {
  dirty = true;
});

els.start.addEventListener('click', () => {
  void start();
});

els.stop.addEventListener('click', stop);

window.addEventListener('resize', () => {
  if (running) dirty = true;
});

setMode(1);
syncShapeControls();
els.clampLabel.value = `${els.clamp.value}%`;
els.clampRisk.hidden = Number(els.clamp.value) <= 40;
note('Pick a payload (or use the sample), add a GIF, then Start.');
