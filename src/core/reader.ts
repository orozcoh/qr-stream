import { MAX_FRAME_PAYLOAD, qrCapacity } from './capacity.js';
import { gunzip } from './compress.js';
import { NONCE_BYTES, SALT_BYTES, decryptBytes } from './crypto.js';
import { PayloadTooLargeError, QrStreamError } from './errors.js';
import { FountainDecoder } from './fountain.js';
import { GCM_TAG_BYTES, MAX_META_OVERHEAD, resolveReaderLimits } from './limits.js';
import { decodeMeta, readVarint, type StreamMeta } from './meta.js';
import { FLAG_ENCRYPTED, FLAG_GZIP, decodePacket } from './packet.js';
import { FRAME_OVERHEAD, MAX_FRAME_TEXT_BYTES, MAX_WIRE_BYTES, PRESETS, type ReaderLimits } from './types.js';

export type AddResult = 'accepted' | 'duplicate' | 'stale-session' | 'invalid';

export interface QrStreamReaderOptions {
  /**
   * Transfer budgets for this reader instance. Initial configuration: a
   * change on a later render does not rebuild an in-progress reader.
   */
  limits?: ReaderLimits;
}

/**
 * What the first accepted frame says about the session.
 *
 * `frameText` is the public, unauthenticated label carried by a wire 2 frame;
 * it is `''` for wire 1. The reader does not verify that later frames repeat
 * the same text, so this is specifically the first frame's label.
 */
export interface StreamInfo {
  readonly wireVersion: 1 | 2;
  readonly encrypted: boolean;
  readonly frameText: string;
}

export interface QrStreamReader {
  /** The session this reader has locked onto, or null before the first frame. */
  sessionId(): number | null;
  /** The first accepted frame's wire version, encryption flag, and public label. */
  streamInfo(): StreamInfo | null;
  add(packetBytes: Uint8Array): AddResult;
  /**
   * `received` counts distinct symbols accepted, including ones that have not
   * solved a block yet. It is the honest "scanning" progress; `solved` is the
   * decoder's completion progress.
   */
  progress(): { solved: number; k: number; received: number };
  /** Forgets everything, including the session lock. */
  reset(): void;
  /** Resolves to null until every block has arrived. */
  result(passphrase?: string): Promise<{ data: Uint8Array; meta: StreamMeta } | null>;
}

const SUPPORTED_WIRE_VERSIONS = new Set([1, 2]);
const RESERVED_FLAGS = ~(FLAG_GZIP | FLAG_ENCRYPTED) & 0xff;
const MAX_KDF_ITERATIONS = 2_000_000;
const utf8 = new TextDecoder();

/**
 * The writer caps a frame at `qrCapacity(version) - FRAME_OVERHEAD`. The
 * version-40 / ECC-L table value (2953) is the raw QR capacity, not a legal
 * packet payload, so the receiver must use the smaller writer bound.
 */
const MAX_BLOCK_SIZE = MAX_FRAME_PAYLOAD - FRAME_OVERHEAD;
/**
 * The smallest legal block: the fast preset with the full 100-byte frame text
 * and its NUL terminator. A 1 MiB stream can declare more source blocks when
 * the text is longer, so the bound must use this case, not the no-text one.
 */
const MIN_PRESET_BLOCK_SIZE = qrCapacity(PRESETS.fast.version) - FRAME_OVERHEAD - MAX_FRAME_TEXT_BYTES - 1;

/**
 * The largest payload a legal default transfer can produce, including
 * metadata, the varint prefix, and the GCM tag. Derived from the hard wire
 * ceiling, never from a caller-lowered reader limit.
 */
const MAX_STREAM_BYTES = MAX_WIRE_BYTES + MAX_META_OVERHEAD + GCM_TAG_BYTES;

/**
 * Largest source-block count a legal stream can declare. At the smallest
 * preset a 1 MiB transfer needs ~1252 blocks without frame text and ~1424 with
 * the full 100-byte prefix; accepting the u16 limit (65535) would let a tiny
 * frame drive the fountain decoder's superlinear work.
 *
 * @internal
 */
export const MAX_SOURCE_BLOCKS = Math.ceil(MAX_STREAM_BYTES / MIN_PRESET_BLOCK_SIZE);

/** Fail before a crypto call that would otherwise surface an opaque TypeError. */
function requireWebCrypto(): Crypto {
  const api = (globalThis as { crypto?: Crypto }).crypto;
  if (!api?.subtle) {
    throw new QrStreamError(
      'UNSUPPORTED_RUNTIME',
      'Web Crypto is not available; use a secure context in a modern browser',
      {
        recovery: 'upgrade-browser',
      },
    );
  }
  return api;
}

async function sha256(api: Crypto, bytes: Uint8Array): Promise<Uint8Array> {
  try {
    return new Uint8Array(await api.subtle.digest('SHA-256', bytes as BufferSource));
  } catch (cause) {
    throw new QrStreamError('CRYPTO_FAILED', 'failed to hash the payload', { cause, recovery: 'retry' });
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Everything a peer frame claims about the stream, checked before we trust it. */
function isPlausible(
  packet: {
    version: number;
    flags: number;
    k: number;
    blockSize: number;
    payload: Uint8Array;
    frameText?: Uint8Array;
  },
  maxWireBytes: number,
): boolean {
  if (!SUPPORTED_WIRE_VERSIONS.has(packet.version)) return false;
  // The layout and the version byte must agree. A text-less wire 2 frame or a
  // wire 1 frame carrying text is malformed, even if its CRC is valid.
  if (packet.version === 1 && packet.frameText !== undefined) return false;
  if (packet.version === 2 && packet.frameText === undefined) return false;
  if ((packet.flags & RESERVED_FLAGS) !== 0) return false;
  if (packet.k < 1 || packet.k > MAX_SOURCE_BLOCKS) return false;
  if (packet.blockSize < 1 || packet.blockSize > MAX_BLOCK_SIZE) return false;
  // A stream this reader accepts can be at most its wire budget plus metadata
  // overhead and the tag, plus the padding of the final block. This rejects a
  // peer that declares a huge K with a large blockSize even when each
  // individual field is within its type's range.
  const streamBudget = maxWireBytes + MAX_META_OVERHEAD + GCM_TAG_BYTES + packet.blockSize;
  if (packet.k * packet.blockSize > streamBudget) return false;
  // The writer always pads to blockSize, so a short payload is malformed even
  // for the final source block. Rejecting it here keeps a later good copy from
  // being swallowed as a duplicate.
  if (packet.payload.length !== packet.blockSize) return false;
  return true;
}

/**
 * Reassembles a stream from whatever frames the camera managed to read.
 *
 * The reader locks to the first `sessionId` it sees so a stray stream in the
 * room cannot contaminate an in-progress transfer, and keeps the reassembled
 * ciphertext after a failed decrypt so a mistyped passphrase costs a retype,
 * not another scan.
 */
export function createQrStreamReader(options: QrStreamReaderOptions = {}): QrStreamReader {
  const limits = resolveReaderLimits(options.limits);
  let lockedSession: number | null = null;
  let lockedVersion = 0;
  let lockedFlags = 0;
  let lockedK = 0;
  let lockedBlockSize = 0;
  let info: StreamInfo | null = null;
  let decoder: FountainDecoder | null = null;
  let assembled: Uint8Array | null = null;
  let meta: StreamMeta | null = null;
  let assemblyError: Error | null = null;
  let generation = 0;
  let cachedResult: { data: Uint8Array; meta: StreamMeta } | null = null;
  const seen = new Set<number>();

  const reset = (): void => {
    lockedSession = null;
    lockedVersion = 0;
    lockedFlags = 0;
    lockedK = 0;
    lockedBlockSize = 0;
    info = null;
    decoder = null;
    assembled = null;
    meta = null;
    assemblyError = null;
    cachedResult = null;
    generation += 1;
    seen.clear();
  };

  const complete = (): void => {
    if (assembled !== null || assemblyError !== null) return;
    const bytes = decoder?.assemble() ?? null;
    if (bytes === null) return;

    try {
      const { value: metaLen, next } = readVarint(bytes, 0);
      if (metaLen > bytes.length - next) {
        throw new QrStreamError('INVALID_METADATA', 'metadata length exceeds payload', { recovery: 'rescan' });
      }
      const parsed = decodeMeta(bytes.subarray(next, next + metaLen));

      if (parsed.plainLen > limits.maxDecodedBytes) {
        throw new PayloadTooLargeError('decoded', parsed.plainLen, limits.maxDecodedBytes);
      }
      if (parsed.iterations > MAX_KDF_ITERATIONS) {
        throw new QrStreamError('INVALID_METADATA', 'absurd KDF iteration count', { recovery: 'rescan' });
      }

      const bodyLen = bytes.length - next - metaLen;
      const encrypted = (lockedFlags & FLAG_ENCRYPTED) !== 0;
      const requiredWire = parsed.wireLen + (encrypted ? GCM_TAG_BYTES : 0);
      if (requiredWire > bodyLen) {
        throw new QrStreamError('PAYLOAD_CORRUPT', 'wire length exceeds payload', { recovery: 'rescan' });
      }

      if (encrypted) {
        if (parsed.salt?.length !== SALT_BYTES || parsed.nonce?.length !== NONCE_BYTES || parsed.iterations < 1) {
          throw new QrStreamError('INVALID_METADATA', 'invalid encryption parameters in metadata', {
            recovery: 'rescan',
          });
        }
      }

      assembled = bytes;
      meta = parsed;
    } catch (cause) {
      assemblyError = cause instanceof Error ? cause : new Error(String(cause));
    }
  };

  return {
    sessionId: () => lockedSession,

    streamInfo: () => info,

    progress() {
      return { solved: decoder?.solvedCount ?? 0, k: decoder?.sourceCount ?? 0, received: seen.size };
    },

    reset,

    add(packetBytes: Uint8Array): AddResult {
      const packet = decodePacket(packetBytes);
      if (packet === null) return 'invalid';
      if (!isPlausible(packet, limits.maxWireBytes)) return 'invalid';

      if (lockedSession === null) {
        lockedSession = packet.sessionId;
        lockedVersion = packet.version;
        lockedFlags = packet.flags;
        lockedK = packet.k;
        lockedBlockSize = packet.blockSize;
        info = {
          wireVersion: packet.version === 2 ? 2 : 1,
          encrypted: (packet.flags & FLAG_ENCRYPTED) !== 0,
          frameText: packet.frameText === undefined ? '' : utf8.decode(packet.frameText),
        };
        decoder = new FountainDecoder(packet.k, packet.blockSize, packet.sessionId);
      } else {
        if (packet.sessionId !== lockedSession) return 'stale-session';
        // The wire layout, K, blockSize, and flags are session constants. A
        // frame that disagrees is malformed and must not burn a symbol index
        // in `seen`.
        if (
          packet.version !== lockedVersion ||
          packet.k !== lockedK ||
          packet.blockSize !== lockedBlockSize ||
          packet.flags !== lockedFlags
        ) {
          return 'invalid';
        }
      }

      // The payload cannot change once assembled. Further frames are pure work.
      if (assembled !== null || assemblyError !== null) return 'duplicate';
      if (seen.has(packet.symbolIdx)) return 'duplicate';

      decoder?.add(packet.symbolIdx, packet.payload);
      seen.add(packet.symbolIdx);
      if (decoder?.isComplete) complete();

      return 'accepted';
    },

    async result(passphrase?: string) {
      if (assemblyError !== null) throw assemblyError;
      if (assembled === null || meta === null) return null;
      if (cachedResult !== null) return cachedResult;

      const api = requireWebCrypto();
      const myGeneration = generation;
      const parsed = meta;
      const bytes = assembled;
      const { value: metaLen, next } = readVarint(bytes, 0);
      const metaBytes = bytes.subarray(next, next + metaLen);
      const body = bytes.subarray(next + metaLen);
      const encrypted = (lockedFlags & FLAG_ENCRYPTED) !== 0;

      let wire: Uint8Array;
      if (encrypted) {
        wire = await decryptBytes(
          body.subarray(0, parsed.wireLen + GCM_TAG_BYTES),
          passphrase ?? '',
          parsed.salt as Uint8Array,
          parsed.nonce as Uint8Array,
          parsed.iterations,
          metaBytes,
        );
        if (generation !== myGeneration) return null;
      } else {
        wire = body.subarray(0, parsed.wireLen);
      }

      const data = (lockedFlags & FLAG_GZIP) !== 0 ? await gunzip(wire, limits.maxDecodedBytes) : wire;
      if (generation !== myGeneration) return null;

      if (data.length > limits.maxDecodedBytes) {
        throw new PayloadTooLargeError('decoded', data.length, limits.maxDecodedBytes);
      }
      if (data.length !== parsed.plainLen) {
        throw new QrStreamError('PAYLOAD_CORRUPT', 'decoded length does not match metadata plainLen', {
          recovery: 'rescan',
        });
      }

      const digest = await sha256(api, data);
      if (generation !== myGeneration) return null;
      if (!sameBytes(digest, parsed.sha256)) {
        throw new QrStreamError(
          'PAYLOAD_CORRUPT',
          'payload checksum mismatch: the transfer is corrupt, scan it again',
          {
            recovery: 'rescan',
          },
        );
      }

      cachedResult = { data, meta: parsed };
      return cachedResult;
    },
  };
}
