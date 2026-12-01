import { useCallback, useMemo, useRef, useState } from 'react';
import { QrStreamError, WrongKeyError, isQrStreamError } from '../core/errors.js';
import type { StreamMeta } from '../core/meta.js';
import { createQrStreamReader, type QrStreamReader, type StreamInfo } from '../core/reader.js';
import type { ReaderLimits } from '../core/types.js';

export interface UseQrStreamReaderOptions {
  passphrase?: string;
  /**
   * Transfer budgets. Initial configuration: they are read when the reader is
   * created on the first render (invalid values throw during that render), and
   * changing them later does not rebuild an in-progress reader.
   */
  limits?: ReaderLimits;
}

export interface UseQrStreamReaderResult {
  /** The first accepted frame's wire version, encryption flag, and public label. */
  streamInfo: StreamInfo | null;
  progress: { solved: number; k: number; received: number };
  /** Symbols accepted in the last second — the number the human reads off. */
  solveRate: number;
  result: { data: Uint8Array; meta: StreamMeta } | null;
  /** The transfer is complete and encrypted, but no passphrase has been supplied. */
  needsPassphrase: boolean;
  wrongKey: boolean;
  /** Frames from a different transfer keep arriving while this one is stuck. */
  stale: boolean;
  error: QrStreamError | null;
  add(bytes: Uint8Array): void;
  retryKey(passphrase: string): Promise<void>;
  reset(): void;
}

const RATE_WINDOW_MS = 1000;
/** Consecutive foreign frames before we offer to abandon the locked session. */
const STALE_PROMPT_THRESHOLD = 12;

/**
 * Reassembles a stream and reports how fast it is going.
 *
 * `solveRate` is an absolute number rather than a comparison against the
 * sender: the two people are in the same room, so one glance at the sender's
 * displayed fps is a better signal than anything the receiver could infer.
 */
export function useQrStreamReader(options: UseQrStreamReaderOptions = {}): UseQrStreamReaderResult {
  // Limits are initial configuration, so they are read only when the reader is
  // first created. Lazy initialisation keeps a render from constructing (and
  // discarding) a reader on every pass.
  const readerRef = useRef<QrStreamReader | null>(null);
  if (readerRef.current === null) {
    readerRef.current = createQrStreamReader({ limits: options.limits });
  }
  const reader = readerRef.current;
  const stampsRef = useRef<number[]>([]);
  const finishingRef = useRef(false);
  const failedHardRef = useRef(false);
  const staleRef = useRef(0);
  const epochRef = useRef(0);
  const finishedRef = useRef(false);

  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [progress, setProgress] = useState({ solved: 0, k: 0, received: 0 });
  const [solveRate, setSolveRate] = useState(0);
  const [result, setResult] = useState<{ data: Uint8Array; meta: StreamMeta } | null>(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [wrongKey, setWrongKey] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<QrStreamError | null>(null);

  const finish = useCallback(
    async (passphrase: string | undefined, attempted: boolean) => {
      // One derivation at a time: a burst of frames arriving together must not
      // start several 600k-iteration PBKDF2 jobs.
      if (finishingRef.current || failedHardRef.current) return;
      finishingRef.current = true;
      const myEpoch = epochRef.current;
      try {
        const assembled = await reader.result(passphrase);
        // A reset or a second session while the derivation was in flight must not
        // deliver the abandoned transfer.
        if (epochRef.current !== myEpoch) return;
        if (assembled === null) return;
        setResult(assembled);
        setNeedsPassphrase(false);
        setWrongKey(false);
        setError(null);
      } catch (cause) {
        if (epochRef.current !== myEpoch) return;
        if (cause instanceof WrongKeyError) {
          setNeedsPassphrase(true);
          if (attempted) {
            setWrongKey(true);
            setError(cause);
          } else {
            // An empty initial attempt is not a failed password: prompt instead
            // of claiming the user entered the wrong key.
            setWrongKey(false);
            setError(null);
          }
        } else {
          // A checksum or decompression failure will fail identically forever;
          // retrying it at camera frame rate would spin.
          failedHardRef.current = true;
          setNeedsPassphrase(false);
          setError(
            isQrStreamError(cause)
              ? cause
              : new QrStreamError('INVALID_ARGUMENT', cause instanceof Error ? cause.message : String(cause), {
                  cause,
                }),
          );
        }
      } finally {
        finishingRef.current = false;
      }
    },
    [reader],
  );

  const add = useCallback(
    (bytes: Uint8Array) => {
      const outcome = reader.add(bytes);

      if (outcome === 'stale-session') {
        staleRef.current += 1;
        if (staleRef.current === STALE_PROMPT_THRESHOLD) setStale(true);
        return;
      }
      if (outcome !== 'accepted') return;

      staleRef.current = 0;
      setStale(false);
      setStreamInfo(reader.streamInfo());

      const now = performance.now();
      const stamps = stampsRef.current;
      stamps.push(now);
      while (stamps.length > 0 && now - (stamps[0] as number) > RATE_WINDOW_MS) stamps.shift();

      const next = reader.progress();
      setProgress(next);
      setSolveRate(stamps.length);

      if (next.k > 0 && next.solved === next.k && !finishedRef.current) {
        // Completion is a one-shot event. Further frames are still accepted by
        // the core reader as duplicates, but they must not re-run PBKDF2 or
        // re-fire the host callback.
        finishedRef.current = true;
        const attempted = options.passphrase !== undefined && options.passphrase.trim() !== '';
        void finish(attempted ? options.passphrase : undefined, attempted);
      }
    },
    [finish, options.passphrase, reader],
  );

  const retryKey = useCallback(
    async (passphrase: string) => {
      failedHardRef.current = false;
      if (passphrase.trim() === '') return;
      await finish(passphrase, true);
    },
    [finish],
  );

  const reset = useCallback(() => {
    reader.reset();
    stampsRef.current = [];
    finishingRef.current = false;
    failedHardRef.current = false;
    staleRef.current = 0;
    epochRef.current += 1;
    finishedRef.current = false;
    setStreamInfo(null);
    setProgress({ solved: 0, k: 0, received: 0 });
    setSolveRate(0);
    setResult(null);
    setNeedsPassphrase(false);
    setWrongKey(false);
    setStale(false);
    setError(null);
  }, [reader]);

  return useMemo(
    () => ({ streamInfo, progress, solveRate, result, needsPassphrase, wrongKey, stale, error, add, retryKey, reset }),
    [streamInfo, progress, solveRate, result, needsPassphrase, wrongKey, stale, error, add, retryKey, reset],
  );
}
