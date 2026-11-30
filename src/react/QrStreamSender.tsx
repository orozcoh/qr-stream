import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { DEFAULT_MAX_GIF_BYTES } from '../browser/gif-support.js';
import type { GifArt } from '../browser/gif.js';
import { estimateTransferSeconds, quantizeFps, renderQrStream, type RenderController } from '../browser/render.js';
import { QrStreamError, RenderError } from '../core/errors.js';
import { truncateUtf8 } from '../core/text.js';
import { MAX_FRAME_TEXT_BYTES, MAX_INPUT_BYTES, PRESETS, type PresetName, type TransferLimits } from '../core/types.js';
import type { QrStreamWriter } from '../core/writer.js';
import type { ArtRasterOptions } from '../qr/art.js';
import { ErrorText } from './ErrorText.js';
import { describeAcceptTypes, matchesAccept } from './file-accept.js';
import { formatQrString, resolveQrStreamStrings, type QrStreamStrings } from './strings.js';
import { ensureQrStreamStyles } from './styles.js';
import { useQrStreamWriter } from './useQrStreamWriter.js';

ensureQrStreamStyles();

/** The live mapping from art pixels to QR modules. */
export interface QrStreamArtSettings {
  /** Dark-module clamp, 0-1. The UI supports 0.1-0.7. */
  clamp: number;
  /** Colour light modules too. */
  duotone: boolean;
  /** Keep finder and timing patterns black/white. */
  keepFunctionPatternsBlack: boolean;
}

/** Everything a host needs to export the sender's current stream as a GIF. */
export interface QrStreamExportSnapshot {
  writer: QrStreamWriter;
  version: number;
  preset: PresetName;
  fps: number;
  filename: string;
  art: GifArt | null;
  artOptions: ArtRasterOptions;
  settings: QrStreamArtSettings;
}

/** Imperative handle exposed by `QrStreamSender` for host-side exporters. */
export interface QrStreamSenderHandle {
  /**
   * Resolve the current writer and art (decoding the selected GIF on demand),
   * then return a snapshot of the effective settings. Null when no payload is
   * ready.
   */
  createExportSnapshot(options?: { signal?: AbortSignal }): Promise<QrStreamExportSnapshot | null>;
}

/** Options for the optional animated-GIF skin. */
export interface QrStreamSenderArtOptions {
  /** A GIF URL or Blob. Omit to show the file picker. */
  gif?: string | Blob;
  /** Show the GIF picker and mapping controls. Defaults to true. */
  controls?: boolean;
  /** Initial dark-module clamp, 0-1. Ignored when `settings` is provided. */
  clamp?: number;
  /** Initial duotone state. Ignored when `settings` is provided. */
  duotone?: boolean;
  /** Initial pattern state. Ignored when `settings` is provided. */
  keepFunctionPatternsBlack?: boolean;
  /**
   * Controlled settings for a host that renders its own controls. When set,
   * the component never keeps its own mapping state; pair it with
   * `onSettingsChange` and `controls: false`.
   */
  settings?: QrStreamArtSettings;
  /** Called whenever a built-in control changes the mapping. */
  onSettingsChange?(settings: QrStreamArtSettings): void;
  /** Frame cache cap. Defaults to 240, further limited by a 32 MB budget. */
  maxFrames?: number;
  /** Reject a GIF larger than this before decoding. Defaults to 20 MiB. */
  maxGifBytes?: number;
}

export interface QrStreamSenderProps {
  /** Shown above the code. Default `"qr-stream"`. */
  title?: string;
  /**
   * Restrict the file picker, using the HTML `accept` attribute's syntax:
   * `.json`, `.json,.csv`, `application/json`, `image/*`. Omitted accepts any file.
   */
  accept?: string;
  /** Tighter size limit than the library's, in bytes. */
  maxBytes?: number;
  /**
   * Core transfer budgets. The file picker pre-checks against the input budget
   * and `maxBytes`; the writer's wire-size check remains final.
   */
  limits?: TransferLimits;
  /**
   * Optional public text carried at the start of every frame, so a generic QR
   * scanner shows prose before the binary. Initial value; the packaged sender
   * renders its own input, and a later prop change replaces the field. Empty
   * keeps the wire 1 layout.
   */
  frameText?: string;
  /**
   * Stop the stream when this turns false. The selected file and settings are
   * kept; starting again is a click. Default `true`.
   */
  active?: boolean;
  /** Called when the stream starts or stops, for embedding apps. */
  onRunningChange?(running: boolean): void;
  className?: string;
  /** Copy overrides; every visible label is translatable. */
  strings?: Partial<QrStreamStrings>;
  /** Host translation for writer errors. Defaults to `error.message`. */
  formatError?(error: QrStreamError): string;
  /**
   * Enable the GIF module skin. `true` shows the picker and controls; an object
   * can preselect a GIF and initial mapping. Smooth playback is the only mode.
   * Without a GIF the sender streams a plain code.
   */
  art?: boolean | QrStreamSenderArtOptions;
}

function gifLabelFor(source: string | Blob | undefined): string {
  if (source === undefined) return '';
  if (typeof source === 'string') {
    const name = source.split('/').pop();
    return name === undefined || name === '' ? source : name;
  }
  const name = (source as File).name;
  return typeof name === 'string' && name !== '' ? name : 'GIF';
}

function clampPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 20;
  return Math.max(10, Math.min(70, Math.round(value * 100)));
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function abortError(): DOMException {
  return new DOMException('The GIF export was aborted.', 'AbortError');
}

/** A rejection notice kept as a template so a later translation still applies. */
interface Notice {
  readonly kind: 'fileTypeRejected' | 'fileTooLarge';
  readonly values: Readonly<Record<string, string | number>>;
}

function formatEstimate(seconds: number): string {
  if (seconds < 60) return `~${seconds} s`;
  return `~${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export const QrStreamSender = forwardRef<QrStreamSenderHandle, QrStreamSenderProps>(function QrStreamSender(
  {
    title = 'qr-stream',
    accept,
    maxBytes,
    limits,
    frameText: frameTextProp,
    active = true,
    onRunningChange,
    className,
    strings,
    formatError,
    art,
  }: QrStreamSenderProps,
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<RenderController | null>(null);
  const runningRef = useRef(false);
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;
  const passphraseId = useId();
  const gifHintId = useId();
  const frameTextId = useId();
  const frameTextHintId = useId();

  const artConfig = art === undefined || art === false ? null : art === true ? {} : art;
  const artEnabled = artConfig !== null;
  const showArtControls = artEnabled && (artConfig?.controls ?? true);
  const initialGif = artConfig?.gif;

  const [data, setData] = useState<Uint8Array | null>(null);
  const [filename, setFilename] = useState('payload');
  const [preset, setPreset] = useState<PresetName>('balanced');
  const [passphrase, setPassphrase] = useState('');
  const [frameText, setFrameText] = useState(frameTextProp ?? '');
  const [fps, setFps] = useState(PRESETS.balanced.fps);
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [localError, setLocalError] = useState<QrStreamError | null>(null);
  const [gifSource, setGifSource] = useState<string | Blob | null>(initialGif ?? null);
  const [gifName, setGifName] = useState(() => gifLabelFor(initialGif));
  const [gifEpoch, setGifEpoch] = useState(0);
  const [clampPct, setClampPct] = useState(() => clampPercent(artConfig?.clamp));
  const [duotone, setDuotone] = useState(artConfig?.duotone === true);
  const [keepPatterns, setKeepPatterns] = useState(artConfig?.keepFunctionPatternsBlack !== false);
  const [artLoading, setArtLoading] = useState(false);
  const [artInfo, setArtInfo] = useState<{
    animated: boolean;
    truncated: boolean;
    frameCount: number;
  } | null>(null);
  // The live controller is created once per writer; a frame-rate change is a
  // controller setting, not a reason to rebuild the stream.
  const fpsRef = useRef(fps);
  fpsRef.current = fps;

  const maxGifBytes =
    typeof artConfig?.maxGifBytes === 'number' && Number.isFinite(artConfig.maxGifBytes) && artConfig.maxGifBytes > 0
      ? artConfig.maxGifBytes
      : DEFAULT_MAX_GIF_BYTES;

  const controlled = artConfig?.settings;
  const effectiveClampPct = controlled?.clamp === undefined ? clampPct : clampPercent(controlled.clamp);
  const effectiveDuotone = controlled?.duotone ?? duotone;
  const effectiveKeepPatterns = controlled?.keepFunctionPatternsBlack ?? keepPatterns;
  const controlsReadOnly = controlled !== undefined && artConfig?.onSettingsChange === undefined;
  const mappingDisabled = controlsReadOnly || gifSource === null;

  const settings: QrStreamArtSettings = {
    clamp: effectiveClampPct / 100,
    duotone: effectiveDuotone,
    keepFunctionPatternsBlack: effectiveKeepPatterns,
  };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const updateSettings = (next: QrStreamArtSettings): void => {
    if (controlled === undefined) {
      setClampPct(clampPercent(next.clamp));
      setDuotone(next.duotone);
      setKeepPatterns(next.keepFunctionPatternsBlack);
    }
    artConfig?.onSettingsChange?.(next);
  };

  const artOptionsRef = useRef({
    maxDarkLuma: settings.clamp,
    duotone: settings.duotone,
    keepFunctionPatternsBlack: settings.keepFunctionPatternsBlack,
  });
  artOptionsRef.current = {
    maxDarkLuma: settings.clamp,
    duotone: settings.duotone,
    keepFunctionPatternsBlack: settings.keepFunctionPatternsBlack,
  };

  const artCacheRef = useRef<{ key: string; art: GifArt } | null>(null);
  const payloadInputRef = useRef<HTMLInputElement | null>(null);
  const gifInputRef = useRef<HTMLInputElement | null>(null);
  const startEpochRef = useRef(0);
  const startingRef = useRef(false);
  const decodeAbortRef = useRef<AbortController | null>(null);
  const propGifRef = useRef(initialGif);
  const propFrameTextRef = useRef(frameTextProp);

  // Keep the source in sync when the host changes the `gif` prop, without
  // treating an inline object/array identity as a change.
  useEffect(() => {
    if (propGifRef.current === initialGif) return;
    propGifRef.current = initialGif;
    setGifSource(initialGif ?? null);
    setGifName(gifLabelFor(initialGif));
    setGifEpoch((value) => value + 1);
    artCacheRef.current = null;
  }, [initialGif]);

  useEffect(() => {
    if (propFrameTextRef.current === frameTextProp) return;
    propFrameTextRef.current = frameTextProp;
    setFrameText(frameTextProp ?? '');
  }, [frameTextProp]);

  const text = resolveQrStreamStrings(strings);

  const limit =
    typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.min(maxBytes, MAX_INPUT_BYTES)
      : MAX_INPUT_BYTES;

  const { writer, error } = useQrStreamWriter({
    data,
    filename,
    preset,
    ...(passphrase ? { passphrase } : {}),
    ...(frameText ? { frameText } : {}),
    ...(limits ? { limits } : {}),
  });

  // A GIF decode is async; the file/passphrase may change while it runs. Never
  // start a controller with a writer that has since been replaced.
  const writerRef = useRef(writer);
  writerRef.current = writer;

  const resolveArtSource = useCallback(
    async (currentWriter: QrStreamWriter, signal: AbortSignal): Promise<GifArt | null> => {
      if (!artEnabled || gifSource === null) {
        setArtInfo(null);
        return null;
      }

      const size = currentWriter.version * 4 + 17;
      const cacheKey = `${gifEpoch}:${size}`;
      const cached = artCacheRef.current;
      if (cached !== null && cached.key === cacheKey) {
        setArtInfo({
          animated: cached.art.animated,
          truncated: cached.art.truncated,
          frameCount: cached.art.frameCount,
        });
        return cached.art;
      }

      setArtLoading(true);
      try {
        const { createGifArt } = await import('../browser/gif.js');
        const created = await createGifArt(gifSource, {
          size,
          maxSourceBytes: maxGifBytes,
          ...(artConfig?.maxFrames === undefined ? {} : { maxFrames: artConfig.maxFrames }),
          signal,
        });
        if (signal.aborted) {
          throw new DOMException('The GIF load was aborted.', 'AbortError');
        }
        artCacheRef.current = { key: cacheKey, art: created };
        setArtInfo({
          animated: created.animated,
          truncated: created.truncated,
          frameCount: created.frameCount,
        });
        return created;
      } finally {
        setArtLoading(false);
      }
    },
    [artEnabled, gifSource, gifEpoch, artConfig?.maxFrames, maxGifBytes],
  );

  const stop = useCallback(() => {
    startEpochRef.current += 1;
    decodeAbortRef.current?.abort();
    decodeAbortRef.current = null;
    startingRef.current = false;
    setStarting(false);
    setArtLoading(false);
    controllerRef.current?.stop();
    controllerRef.current = null;
    runningRef.current = false;
    setRunning(false);
    onRunningChangeRef.current?.(false);
  }, []);

  const start = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!writer || !canvas || startingRef.current) return;

    const epoch = startEpochRef.current + 1;
    startEpochRef.current = epoch;
    decodeAbortRef.current?.abort();
    const abort = new AbortController();
    decodeAbortRef.current = abort;
    startingRef.current = true;
    setStarting(true);
    setLocalError(null);

    controllerRef.current?.stop();
    controllerRef.current = null;
    runningRef.current = false;
    setRunning(false);

    try {
      const artSource = await resolveArtSource(writer, abort.signal);

      if (epoch !== startEpochRef.current || abort.signal.aborted || writerRef.current !== writer) return;

      let controller: RenderController;
      try {
        controller = renderQrStream({
          writer,
          canvas,
          fps: fpsRef.current,
          ...(artSource === null ? {} : { art: artSource, artOptions: artOptionsRef.current }),
        });
        controller.play();
      } catch (cause) {
        // A failed paint must not leave the UI claiming a stream is running (or
        // reject an onClick handler the host never awaits).
        runningRef.current = false;
        setRunning(false);
        onRunningChangeRef.current?.(false);
        setLocalError(new RenderError('The QR display could not start.', { cause, recovery: 'retry' }));
        return;
      }

      controllerRef.current = controller;
      runningRef.current = true;
      setRunning(true);
      setLocalError(null);
      onRunningChangeRef.current?.(true);
    } catch (cause) {
      if (!isAbortError(cause)) {
        setLocalError(
          cause instanceof QrStreamError
            ? cause
            : new RenderError('The GIF could not be prepared.', { cause, recovery: 'retry' }),
        );
      }
    } finally {
      if (decodeAbortRef.current === abort) decodeAbortRef.current = null;
      startingRef.current = false;
      setStarting(false);
      setArtLoading(false);
    }
  }, [writer, resolveArtSource]);

  const createExportSnapshot = useCallback(
    async (options?: { signal?: AbortSignal }): Promise<QrStreamExportSnapshot | null> => {
      const currentWriter = writerRef.current;
      if (currentWriter === null) return null;

      const callerSignal = options?.signal;
      if (callerSignal?.aborted === true) throw abortError();

      const controller = new AbortController();
      const forwardAbort = (): void => controller.abort();
      callerSignal?.addEventListener('abort', forwardAbort, { once: true });

      try {
        const art = await resolveArtSource(currentWriter, controller.signal);
        if (controller.signal.aborted) throw abortError();
        if (writerRef.current !== currentWriter) return null;

        return {
          writer: currentWriter,
          version: currentWriter.version,
          preset: currentWriter.preset,
          fps: fpsRef.current,
          filename: currentWriter.meta.filename,
          art,
          artOptions: { ...artOptionsRef.current },
          settings: { ...settingsRef.current },
        };
      } finally {
        callerSignal?.removeEventListener('abort', forwardAbort);
      }
    },
    [resolveArtSource],
  );

  useImperativeHandle(ref, () => ({ createExportSnapshot }), [createExportSnapshot]);

  useEffect(() => stop, [stop]);

  // A host that keeps the sender mounted in a dialog stops the stream when the
  // dialog closes, but keeps the chosen file and settings for the next open.
  useEffect(() => {
    if (!active) stop();
  }, [active, stop]);

  // A new writer means new blockSize, new K, or a different encryption state.
  // Continuing to paint the old one would keep sending cleartext after a
  // passphrase was typed, so a settings change restarts the stream.
  useEffect(() => {
    if (!runningRef.current) return;

    // The rebuilt writer is not ready yet. Stop the old stream now; the effect
    // runs again when the new writer resolves.
    if (writer === null) {
      controllerRef.current?.stop();
      controllerRef.current = null;
      runningRef.current = false;
      setRunning(false);
      onRunningChangeRef.current?.(false);
      return;
    }

    void start();
  }, [writer, start]);

  useEffect(() => {
    controllerRef.current?.setFps(fps);
  }, [fps]);

  // Mapping changes are live; they must not restart the stream.
  useEffect(() => {
    controllerRef.current?.setArtOptions(artOptionsRef.current);
  }, [effectiveClampPct, effectiveDuotone, effectiveKeepPatterns]);

  const pickGif = (file: File | undefined): void => {
    if (!file) return;
    if (file.type !== '' && file.type !== 'image/gif') {
      setLocalError(new QrStreamError('INVALID_ARGUMENT', 'Choose a GIF file.', { recovery: 'change-input' }));
      return;
    }
    if (file.size > maxGifBytes) {
      setLocalError(
        new QrStreamError(
          'ART_LOAD_FAILED',
          formatQrString(text.gifTooLarge, {
            kb: Math.round(file.size / 1024),
            limit: Math.round(maxGifBytes / 1024),
          }),
          { recovery: 'change-input' },
        ),
      );
      return;
    }

    // Cancel an in-flight decode; it belongs to the previous GIF.
    startEpochRef.current += 1;
    decodeAbortRef.current?.abort();
    decodeAbortRef.current = null;
    startingRef.current = false;
    setArtLoading(false);

    setGifSource(file);
    setGifName(gifLabelFor(file));
    setGifEpoch((value) => value + 1);
    setArtInfo(null);
    setLocalError(null);
    artCacheRef.current = null;
  };

  const removeGif = (): void => {
    startEpochRef.current += 1;
    decodeAbortRef.current?.abort();
    decodeAbortRef.current = null;
    startingRef.current = false;
    setArtLoading(false);
    setGifSource(null);
    setGifName('');
    setGifEpoch((value) => value + 1);
    setArtInfo(null);
    artCacheRef.current = null;
    setLocalError(null);
    if (gifInputRef.current !== null) gifInputRef.current.value = '';
  };

  const pickFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setLocalError(null);

    if (!matchesAccept(file, accept)) {
      setNotice({ kind: 'fileTypeRejected', values: { name: file.name } });
      setData(null);
      return;
    }
    if (file.size > limit) {
      setNotice({
        kind: 'fileTooLarge',
        values: { kb: Math.round(file.size / 1024), limit: Math.round(limit / 1024) },
      });
      setData(null);
      return;
    }

    setNotice(null);
    setFilename(file.name);
    try {
      setData(new Uint8Array(await file.arrayBuffer()));
    } catch (cause) {
      setData(null);
      setLocalError(
        new QrStreamError('COMPRESSION_FAILED', 'The file could not be read.', {
          cause,
          recovery: 'retry',
        }),
      );
    }
  };

  const estimate = writer ? formatEstimate(estimateTransferSeconds(writer.k, quantizeFps(fps))) : '';
  const noticeText =
    notice === null
      ? null
      : formatQrString(notice.kind === 'fileTypeRejected' ? text.fileTypeRejected : text.fileTooLarge, notice.values);

  return (
    <div className={className ? `qrs ${className}` : 'qrs'}>
      <h2 className="qrs__title">{title}</h2>

      <div className="qrs__stage" data-empty={!running}>
        <canvas ref={canvasRef} className="qrs__canvas" role="img" aria-label={text.qrCode} />
        {running ? null : <span className="qrs__placeholder">{writer ? text.ready : text.chooseFile}</span>}
      </div>

      {running ? (
        <label className="qrs__field">
          <span className="qrs__label">{formatQrString(text.speed, { fps, estimate })}</span>
          <input
            className="qrs__range"
            type="range"
            min={1}
            max={30}
            value={fps}
            onChange={(event) => setFps(Number(event.target.value))}
          />
        </label>
      ) : null}

      <button
        type="button"
        className="qrs__button qrs__button--primary"
        onClick={running ? stop : () => void start()}
        disabled={!running && (writer === null || artLoading || starting)}
      >
        {running ? text.stop : starting || artLoading ? text.preparing : text.start}
      </button>

      {running ? (
        <p className="qrs__meta">{text.stopToChange}</p>
      ) : (
        <div className="qrs__settings">
          <div className={showArtControls ? 'qrs__fields qrs__fields--pair' : 'qrs__fields'}>
            <div className="qrs__field">
              <span className="qrs__label">{text.file}</span>
              <input
                ref={payloadInputRef}
                type="file"
                hidden
                {...(accept ? { accept } : {})}
                onChange={(event) => void pickFile(event.target.files?.[0])}
              />
              <button
                type="button"
                className="qrs__input qrs__file-button"
                aria-label={text.selectFile}
                data-testid="file-picker"
                onClick={() => payloadInputRef.current?.click()}
              >
                <span>{text.selectFile}</span>
                <span className="qrs__file-state" aria-hidden="true">
                  {data === null ? '❌' : '✅'}
                </span>
              </button>
              {data === null ? null : <span className="qrs__filename">{filename}</span>}
              {accept ? (
                <span className="qrs__hint">
                  {formatQrString(text.accepts, { types: describeAcceptTypes(accept) })}
                </span>
              ) : null}
            </div>

            {showArtControls ? (
              <div className="qrs__field">
                <span className="qrs__label">{text.gifLabel}</span>
                <input
                  ref={gifInputRef}
                  type="file"
                  hidden
                  accept="image/gif"
                  onChange={(event) => pickGif(event.target.files?.[0])}
                />
                <button
                  type="button"
                  className="qrs__input qrs__file-button"
                  aria-label={text.selectFile}
                  aria-describedby={gifHintId}
                  data-testid="gif-picker"
                  onClick={() => gifInputRef.current?.click()}
                >
                  <span>{text.selectFile}</span>
                  <span className="qrs__file-state" aria-hidden="true">
                    {gifSource === null ? '❌' : '✅'}
                  </span>
                </button>
                {gifSource === null ? null : <span className="qrs__filename">{gifName}</span>}
                <span id={gifHintId} className="qrs__sr-only">
                  {text.gifHint}
                </span>
              </div>
            ) : null}
          </div>

          <label className="qrs__field">
            <span className="qrs__label">{text.density}</span>
            <select
              className="qrs__select"
              value={preset}
              onChange={(event) => {
                const next = event.target.value as PresetName;
                setPreset(next);
                setFps(PRESETS[next].fps);
              }}
            >
              {(Object.keys(PRESETS) as PresetName[]).map((name) => (
                <option key={name} value={name}>
                  {formatQrString(text.densityOption, { name, version: PRESETS[name].version })}
                </option>
              ))}
            </select>
          </label>

          <div className="qrs__field">
            <label className="qrs__label" htmlFor={frameTextId}>
              {text.frameText} <span className="qrs__hint">{text.optional}</span>
            </label>
            <input
              id={frameTextId}
              className="qrs__input"
              type="text"
              value={frameText}
              maxLength={MAX_FRAME_TEXT_BYTES}
              autoComplete="off"
              aria-describedby={frameTextHintId}
              onChange={(event) =>
                setFrameText(new TextDecoder().decode(truncateUtf8(event.target.value, MAX_FRAME_TEXT_BYTES)))
              }
            />
            <span id={frameTextHintId} className="qrs__hint">
              {text.frameTextHint}
            </span>
          </div>

          <div className="qrs__field">
            <label className="qrs__label" htmlFor={passphraseId}>
              {text.passphrase} <span className="qrs__hint">{text.optional}</span>
            </label>
            <input
              id={passphraseId}
              className="qrs__input"
              type="password"
              value={passphrase}
              autoComplete="off"
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder={text.passphraseHint}
            />
          </div>
        </div>
      )}

      {showArtControls && (!running || gifSource !== null) ? (
        <div className="qrs__art" role="group" aria-label={text.gifLabel}>
          {running ? (
            <p className="qrs__meta">
              {formatQrString(text.gifLocked, { name: gifName === '' ? text.unnamed : gifName })}
            </p>
          ) : gifSource === null ? null : (
            <button type="button" className="qrs__button qrs__button--ghost qrs__art-remove" onClick={removeGif}>
              {text.gifRemove}
            </button>
          )}

          {artLoading ? <p className="qrs__meta">{text.artDecoding}</p> : null}
          {artInfo?.truncated ? (
            <p className="qrs__meta">{formatQrString(text.artTruncated, { frames: artInfo.frameCount })}</p>
          ) : null}
          {artInfo !== null && !artInfo.animated ? <p className="qrs__meta">{text.artStatic}</p> : null}
          {gifSource === null ? <p className="qrs__hint">{text.artNeedsGif}</p> : null}

          <label className="qrs__field">
            <span className="qrs__label">
              {formatQrString(text.artClamp, { percent: effectiveClampPct })}
              {effectiveClampPct > 40 ? <span className="qrs__risk"> · {text.artRisky}</span> : null}
            </span>
            <input
              className="qrs__range"
              type="range"
              min={10}
              max={70}
              value={effectiveClampPct}
              disabled={mappingDisabled}
              onChange={(event) => updateSettings({ ...settings, clamp: Number(event.target.value) / 100 })}
            />
          </label>

          <label className="qrs__check">
            <input
              type="checkbox"
              checked={effectiveDuotone}
              disabled={mappingDisabled}
              onChange={(event) => updateSettings({ ...settings, duotone: event.target.checked })}
            />
            <span>{text.artDuotone}</span>
          </label>

          <label className="qrs__check">
            <input
              type="checkbox"
              checked={effectiveKeepPatterns}
              disabled={mappingDisabled}
              onChange={(event) => updateSettings({ ...settings, keepFunctionPatternsBlack: event.target.checked })}
            />
            <span>{text.artKeepPatterns}</span>
          </label>
        </div>
      ) : null}

      <ErrorText error={localError ?? error} {...(formatError ? { formatError } : {})} />
      {noticeText ? (
        <p className="qrs__error" role="alert">
          {noticeText}
        </p>
      ) : null}
    </div>
  );
});
