import zxingUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { createQrStreamReader, isQrStreamError } from '@orozcoh/qr-stream';
import { readQrStream, type CameraController } from '@orozcoh/qr-stream/browser';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';
import './styles.css';

const video = document.querySelector<HTMLVideoElement>('#video');
const startButton = document.querySelector<HTMLButtonElement>('#start');
const stopButton = document.querySelector<HTMLButtonElement>('#stop');
const progress = document.querySelector<HTMLParagraphElement>('#progress');
const resultText = document.querySelector<HTMLParagraphElement>('#result');
const errorText = document.querySelector<HTMLPreElement>('#error');

if (!video || !startButton || !stopButton || !progress || !resultText || !errorText) {
  throw new Error('receiver.html is missing an element');
}

const elements = { video, startButton, stopButton, progress, resultText, errorText };
const reader = createQrStreamReader();
let camera: CameraController | null = null;
let finishing = false;
let completed = false;
let downloadUrl: string | null = null;
/**
 * Bumped by every start and stop. A start that is still awaiting the decoder or
 * the camera compares the value it captured and releases whatever it acquired
 * late, so a Stop pressed mid-acquisition cannot leave a live camera behind.
 */
let generation = 0;

function showError(cause: unknown): void {
  if (!cause) {
    elements.errorText.textContent = '';
    return;
  }
  elements.errorText.textContent = isQrStreamError(cause)
    ? `${cause.code}: ${cause.message} (recovery: ${cause.recovery})`
    : String(cause);
}

function stop(): void {
  generation += 1;
  camera?.stop();
  camera = null;
  elements.startButton.disabled = false;
  elements.stopButton.disabled = true;
}

async function finish(): Promise<void> {
  finishing = true;
  try {
    const received = await reader.result();
    if (!received) return;
    stop();
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    const blob = new Blob([received.data as BlobPart], { type: 'application/octet-stream' });
    downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = received.meta.filename;
    link.textContent = `Save ${received.meta.filename}`;
    elements.resultText.textContent = `${received.meta.filename} — SHA-256 verified. `;
    elements.resultText.append(link);
  } catch (cause) {
    showError(cause);
    stop();
  } finally {
    finishing = false;
  }
}

elements.startButton.addEventListener('click', () => {
  showError(null);
  reader.reset();
  completed = false;
  elements.resultText.textContent = '';
  elements.progress.textContent = '0 / 0 blocks';
  elements.startButton.disabled = true;
  elements.stopButton.disabled = false;

  const myGeneration = ++generation;

  void (async () => {
    try {
      // Imported through `?url`, so the wasm asset is emitted on this origin.
      const decode = await createZXingDecoder({ wasmUrl: zxingUrl });
      if (myGeneration !== generation) {
        await decode.dispose?.();
        return;
      }
      const controller = await readQrStream({ video: elements.video, decode });
      if (myGeneration !== generation || !elements.video.isConnected) {
        controller.stop();
        return;
      }
      camera = controller;
      controller.onSymbol((bytes) => {
        reader.add(bytes);
        const { solved, k } = reader.progress();
        elements.progress.textContent = `${solved} / ${k} blocks`;
        if (k > 0 && solved === k && !finishing && !completed) {
          completed = true;
          void finish();
        }
      });
      controller.onError(showError);
    } catch (cause) {
      // A stop() or a newer start already won; the failure is not the host's.
      if (myGeneration !== generation) return;
      showError(cause);
      stop();
    }
  })();
});

elements.stopButton.addEventListener('click', () => {
  stop();
  reader.reset();
  completed = false;
  elements.progress.textContent = '0 / 0 blocks';
});

window.addEventListener('pagehide', () => {
  stop();
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
});
