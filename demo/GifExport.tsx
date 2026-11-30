import { useId, useRef, useState } from 'react';
import { isQrStreamError } from '@orozcoh/qr-stream';
import { encodeQrStreamGif, type QrStreamGifResult } from '@orozcoh/qr-stream/gif-export';
import type { QrStreamSenderHandle } from '@orozcoh/qr-stream/react';

type Mode = 'preview' | 'transfer';

interface GifExportProps {
  senderRef: { current: QrStreamSenderHandle | null };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function downloadName(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, '').trim();
  return `${base === '' ? 'qr-stream' : base}.gif`;
}

export function GifExport({ senderRef }: GifExportProps) {
  const modeId = useId();
  const [mode, setMode] = useState<Mode>('preview');
  const [useArt, setUseArt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ frame: number; total?: number } | null>(null);
  const [result, setResult] = useState<QrStreamGifResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const start = async (): Promise<void> => {
    if (busy) return;

    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError(null);
    setResult(null);
    setProgress(null);

    try {
      const sender = senderRef.current;
      const snapshot = sender === null ? null : await sender.createExportSnapshot({ signal: controller.signal });
      if (snapshot === null) {
        setError('Choose a file first.');
        return;
      }

      const art = mode === 'preview' || useArt ? snapshot.art : null;
      const gif = await encodeQrStreamGif({
        writer: snapshot.writer,
        ...(art === null ? {} : { art, artOptions: snapshot.artOptions }),
        ...(mode === 'preview'
          ? { durationSeconds: 8, fps: snapshot.fps }
          : { frames: Math.ceil(snapshot.writer.k * 1.25), fps: 10 }),
        scale: 4,
        signal: controller.signal,
        onProgress: (entry) => setProgress({ frame: entry.frame, total: entry.total }),
      });

      const blob = new Blob([gif.bytes.slice()], { type: 'image/gif' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = downloadName(snapshot.filename);
      link.style.display = 'none';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setResult(gif);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(isQrStreamError(cause) ? cause.message : 'The GIF could not be exported.');
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const cancel = (): void => {
    controllerRef.current?.abort();
  };

  return (
    <section className="app-export" aria-label="GIF export">
      <div className="app-export__inner">
        <div className="app-export__row">
          <label className="app-export__label" htmlFor={modeId}>
            GIF mode
          </label>
          <select
            id={modeId}
            className="app-export__select"
            value={mode}
            disabled={busy}
            onChange={(event) => setMode(event.target.value as Mode)}
          >
            <option value="preview">Preview loop (8 s)</option>
            <option value="transfer">Full transfer</option>
          </select>
        </div>

        {mode === 'transfer' ? (
          <label className="app-export__check">
            <input
              type="checkbox"
              checked={useArt}
              disabled={busy}
              onChange={(event) => setUseArt(event.target.checked)}
            />
            <span>Use current art</span>
          </label>
        ) : null}

        <p className="app-export__note">
          {mode === 'preview'
            ? 'Current art and settings, 8 second loop.'
            : 'K + 25% frames, plain unless current art is enabled.'}
        </p>

        <div className="app-export__row">
          <button
            type="button"
            className="app__button app__button--primary"
            data-testid="download-gif"
            disabled={busy}
            onClick={() => void start()}
          >
            {busy ? 'Encoding…' : 'Download GIF'}
          </button>
          {busy ? (
            <button type="button" className="app__button" onClick={cancel}>
              Cancel
            </button>
          ) : null}
        </div>

        {progress !== null ? (
          <p className="app-export__status" role="status">
            Encoding frame {progress.frame}
            {progress.total === undefined ? '' : ` / ${progress.total}`}…
          </p>
        ) : null}

        {error !== null ? (
          <p className="app-export__error" role="alert">
            {error}
          </p>
        ) : null}

        {result !== null ? (
          <p className="app-export__status" data-testid="gif-export-status" role="status">
            Downloaded {result.frameCount} frames · {formatDuration(result.durationMs)} ·{' '}
            {formatBytes(result.bytes.length)}
          </p>
        ) : null}

        <p className="app-export__note">GIFs are recordings. Encrypt sensitive payloads.</p>
      </div>
    </section>
  );
}
