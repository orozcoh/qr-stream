import { crc32 } from './crc32.js';
import { QrStreamError } from './errors.js';
import { HEADER_SIZE, MAX_FRAME_TEXT_BYTES } from './types.js';

/**
 * "QS" — rejects QR codes that belong to something else.
 *
 * @internal
 */
export const MAGIC = 0x5153;

/** @internal */
export const FLAG_GZIP = 1;
/** @internal */
export const FLAG_ENCRYPTED = 2;

/** Wire 2 terminator between the readable text and the packet header. */
const FRAME_TEXT_TERMINATOR = 0;
const EMPTY = new Uint8Array(0);

/** @internal */
export interface Packet {
  version: number;
  flags: number;
  /** Random per transfer; the reader locks to the first one it sees. */
  sessionId: number;
  /** `< k` is a raw source block; `>= k` is a repair symbol. */
  symbolIdx: number;
  /** Source block count. */
  k: number;
  /** Bytes per padded block. */
  blockSize: number;
  /** Meaningful bytes; only the final source block is shorter than blockSize. */
  payload: Uint8Array;
  /**
   * Wire 2 only: UTF-8 bytes before the NUL terminator. Absent on wire 1.
   *
   * @internal
   */
  frameText?: Uint8Array;
}

/**
 * Encode a packet. Layout, big-endian:
 *
 * ```text
 * wire 1: magic u16 | version u8 | flags u8 | sessionId u32 | symbolIdx u16 |
 *         k u16 | blockSize u16 | payloadLen u16 | payload | crc32 u32
 *
 * wire 2: frameText | 0x00 | (the same packet header and body)
 * ```
 *
 * Wire 2 is selected by a non-empty `frameText`; the QR version is unchanged,
 * so the writer must shrink `blockSize` by `frameText.length + 1`.
 *
 * @internal
 */
export function encodePacket(packet: Packet): Uint8Array {
  const { payload } = packet;
  const frameText = packet.frameText ?? EMPTY;
  if (frameText.length > MAX_FRAME_TEXT_BYTES) {
    throw new QrStreamError(
      'INVALID_ARGUMENT',
      `frameText is ${frameText.length} bytes; the limit is ${MAX_FRAME_TEXT_BYTES}`,
    );
  }

  if (packet.version === 2 && frameText.length === 0) {
    throw new QrStreamError('INVALID_ARGUMENT', 'wire 2 requires non-empty frame text');
  }

  const offset = frameText.length > 0 ? frameText.length + 1 : 0;
  const bytes = new Uint8Array(offset + HEADER_SIZE + payload.length + 4);
  const view = new DataView(bytes.buffer);

  if (frameText.length > 0) {
    bytes.set(frameText, 0);
    bytes[frameText.length] = FRAME_TEXT_TERMINATOR;
  }

  view.setUint16(offset, MAGIC);
  view.setUint8(offset + 2, packet.version);
  view.setUint8(offset + 3, packet.flags);
  view.setUint32(offset + 4, packet.sessionId);
  view.setUint16(offset + 8, packet.symbolIdx);
  view.setUint16(offset + 10, packet.k);
  view.setUint16(offset + 12, packet.blockSize);
  view.setUint16(offset + 14, payload.length);
  bytes.set(payload, offset + HEADER_SIZE);
  view.setUint32(
    offset + HEADER_SIZE + payload.length,
    crc32(bytes.subarray(0, offset + HEADER_SIZE + payload.length)),
  );

  return bytes;
}

/**
 * Decode one candidate layout at `offset`, returning `null` for anything that
 * is not a well-formed frame: wrong magic, wrong length, or a CRC mismatch.
 */
function decodeAt(bytes: Uint8Array, offset: number): Packet | null {
  if (bytes.length < offset + HEADER_SIZE + 4) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(offset) !== MAGIC) return null;

  const payloadLen = view.getUint16(offset + 14);
  if (bytes.length !== offset + HEADER_SIZE + payloadLen + 4) return null;

  const blockSize = view.getUint16(offset + 12);
  if (payloadLen > blockSize) return null;

  const expected = view.getUint32(offset + HEADER_SIZE + payloadLen);
  const actual = crc32(bytes.subarray(0, offset + HEADER_SIZE + payloadLen));
  if (expected !== actual) return null;

  return {
    version: view.getUint8(offset + 2),
    flags: view.getUint8(offset + 3),
    sessionId: view.getUint32(offset + 4),
    symbolIdx: view.getUint16(offset + 8),
    k: view.getUint16(offset + 10),
    blockSize,
    payload: bytes.slice(offset + HEADER_SIZE, offset + HEADER_SIZE + payloadLen),
  };
}

/**
 * Decode a packet, returning `null` for anything that is not a well-formed
 * frame of this format. Wire 1 is the no-text layout; wire 2 is tried when the
 * first parse fails and a NUL terminator appears in the first 100 bytes.
 *
 * @internal
 */
export function decodePacket(bytes: Uint8Array): Packet | null {
  const wireOne = decodeAt(bytes, 0);
  if (wireOne !== null) return wireOne;

  // Scan from 0 so a NUL at offset 0 is rejected: the writer emits wire 1
  // when the text is empty, and a zero-length wire 2 prefix has no meaning.
  let textLength = -1;
  const end = Math.min(bytes.length, MAX_FRAME_TEXT_BYTES + 1);
  for (let index = 0; index < end; index += 1) {
    if (bytes[index] === FRAME_TEXT_TERMINATOR) {
      textLength = index;
      break;
    }
  }
  if (textLength < 1) return null;

  const decoded = decodeAt(bytes, textLength + 1);
  if (decoded === null) return null;
  decoded.frameText = bytes.slice(0, textLength);
  return decoded;
}
