# qr-stream wire format

Versions 1 and 2. Version 2 adds an optional human-readable prefix; the packet
header, metadata, fountain coding, and crypto are otherwise unchanged. A stream
with no frame text is byte-for-byte version 1. Every multi-byte field is
**big-endian**. Every frame is the **same size**: the payload is zero-padded to
`blockSize`, so the QR version never changes mid-stream. A QR that changes size
forces the receiving camera to re-hunt scale and position on every frame, which
costs more throughput than a denser code ever buys back.

## Packet header — 16 bytes

Offsets below are for wire 1. On wire 2 the text and its NUL sit before the
header, so every offset shifts by `n + 1`.

| Offset | Size | Field | Type | Meaning |
|---|---|---|---|---|
| 0 | 2 | `magic` | ASCII | `QS`. Lets the reader reject foreign QR codes instantly. |
| 2 | 1 | `version` | u8 | Wire layout: `1` without frame text, `2` with it. |
| 3 | 1 | `flags` | bits | bit0 `gzip`, bit1 `encrypted`. bits 2–7 reserved, must be 0. |
| 4 | 4 | `sessionId` | u32 | Random per transfer. The reader locks to the first one it sees. |
| 8 | 2 | `symbolIdx` | u16 | `< K` → source block, sent raw. `>= K` → repair symbol. |
| 10 | 2 | `K` | u16 | Source block count. Constant for the session. The reader caps it at `MAX_SOURCE_BLOCKS` (1424, the largest a legal 1 MiB stream can produce with a full 100-byte frame text) and rejects a later frame whose `K` disagrees with the first. |
| 12 | 2 | `blockSize` | u16 | Bytes per block: `qrCapacity(qrVersion) − 20` on wire 1, `qrCapacity(qrVersion) − 21 − n` on wire 2. `qrVersion` is the preset's QR version (20–40), **not** the wire `version` field. Constant for the session. The reader caps it at 2933 (the writer's maximum payload), not the raw QR capacity. |
| 14 | 2 | `payloadLen` | u16 | Always equals `blockSize`. Source blocks are zero-padded, so every frame is the same size and every symbol is XOR-compatible. |
| 16 | `blockSize` | `payload` | bytes | Block data, zero-padded to `blockSize`. |
| 16+N | 4 | `crc32` | u32 | IEEE 802.3 over every byte before the CRC: the header and payload, plus the text and NUL on wire 2. |

`symbolIdx` is sent as `n % 65535`, so an unbounded stream still fits the field.
The header index and the fountain payload are both generated from that wrapped
index, so a rollover repeats complete valid packets: the full cycle recurs every
65,535 emissions. Existing receivers deduplicate them, and a late receiver can
start from any repeated cycle.

A frame is rejected unless the magic matches at its layout's offset, the total
length is exactly `headerOffset + HEADER_SIZE + payloadLen + 4`,
`payloadLen <= blockSize`, and the CRC matches. A rejected frame is an
**erasure**, which the fountain code absorbs.

The receiver additionally caps `K` at 1424, caps `blockSize` at 2933, and
requires `K * blockSize` to fit the 1 MiB payload budget plus metadata. These
are receiver-side sanity bounds; an honest writer never exceeds them.

## Version 2 — frame text

Version 2 is version 1 with an optional readable prefix at byte 0:

```text
n bytes UTF-8 text ‖ 0x00 ‖ the same 16-byte header ‖ block ‖ crc32
                            ^ magic "QS" starts at n + 1
```

| Rule | Value |
|---|---|
| `n` | 1–100 UTF-8 bytes |
| `blockSize` | `qrCapacity(qrVersion) − 21 − n` |
| `version` | `2` (the wire field; `qrVersion` is the preset's QR version) |
| `payloadLen` | still equals `blockSize` |
| CRC-32 coverage | text, terminator, header, and payload |

Zero text is **not** version 2. The writer emits the version 1 layout
byte-for-byte, so a no-text transfer stays readable by every older receiver.

The text is normalized before encoding: controls, bidi controls, invisible
format characters, and line separators are replaced with spaces, whitespace is
collapsed, and the result is truncated to 100 bytes on a code-point boundary. A
text that is empty after normalization selects version 1.

The reader tries version 1 at offset 0 first. If that fails, it takes the first
`0x00` at offset `n` (1–100) and requires `QS` at `n + 1`, an exact length, a
matching CRC, and `payloadLen === blockSize`. A text that starts with `QS` is
safe: the version 1 parse fails on length or CRC first. A NUL at offset 0 is
rejected, because the writer never emits a zero-length version 2 prefix.

The text sits outside the metadata block and outside encryption. The frame CRC
proves the text arrived intact; AES-GCM and the payload SHA-256 do not cover it.
Treat it as a public, unauthenticated label.

`QrStreamReader.streamInfo()` exposes the first accepted frame's wire version,
encryption flag, and label as soon as the session locks. The reader does not
require later frames to repeat the same text, so the value is specifically the
first frame's label.

## Metadata block

Carried **inside block 0**, not as a repeated beacon frame — so it costs zero
extra frames, and because block 0 is emitted first in every loop the reader has
the filename after one or two symbols.

| Size | Field | Meaning |
|---|---|---|
| u8 | `metaVersion` | `1`. |
| u8 + n | `filename` | Length-prefixed UTF-8, truncated to 64 bytes on a code-point boundary. |
| u32 | `plainLen` | Original file size. |
| u32 | `wireLen` | Compressed size, before encryption. |
| 32 | `sha256` | SHA-256 of the **original** bytes. The final correctness gate. |
| u16 + n | `salt` | PBKDF2 salt, 16 bytes. Length 0 when not encrypted. |
| u16 + n | `nonce` | AES-GCM nonce, 12 bytes. Length 0 when not encrypted. |
| u32 | `iterations` | PBKDF2 iterations (`600000`). Stored so old streams stay readable. |

For encrypted streams the **exact encoded metadata block** (from `metaVersion`
through `iterations`) is passed to AES-GCM as additional authenticated data.
Tampering with `filename`, `plainLen`, `wireLen`, `sha256`, salt, or nonce
therefore fails decryption instead of silently changing the displayed or saved
name. `plainLen` is also compared with the decoded byte length after
decompression.

The assembled payload is:

```
varint(metaLen) ‖ meta ‖ wireBytes
```

where `wireBytes` is the compressed bytes, or the ciphertext (`wireLen + 16`
bytes, the extra 16 being the GCM tag).

## Pipeline

```
JSON bytes (≤ 1 MiB)
  → gzip                     only when it shrinks the payload
  → AES-256-GCM              only when a passphrase is given
  → meta + wireBytes
  → K blocks of blockSize    zero-padded
  → systematic LT symbols    0..K−1 raw, K.. are XOR combinations
  → packet                   header ‖ payload ‖ crc32 (wire 1)
                             or text ‖ 0x00 ‖ header ‖ payload ‖ crc32 (wire 2)
  → QR byte mode, fixed version, ECC L
```

Decoding inverts it: CRC gate → drop bad frames → fountain → decrypt → gunzip
→ SHA-256 → hand to the caller.

Compress **before** encrypting. Ciphertext is incompressible; the other order
throws away the entire compression win.

## Capacities and presets

Byte-mode capacity at ECC L, by QR version:

| Version | 20 | 25 | 30 | 35 | 40 |
|---|---|---|---|---|---|
| Capacity | 858 | 1273 | 1732 | 2303 | 2953 |
| Block size (no text) | 838 | 1253 | 1712 | 2283 | 2933 |
| Block size (100 B text) | 737 | 1152 | 1611 | 2182 | 2832 |

| Preset | Version | Bytes/frame | Default fps | Blocks for 1 MiB |
|---|---|---|---|---|
| `fast` | 20 | 838 | 15 | ~1252 no text / ~1424 with 100 B |
| `balanced` | 25 | 1253 | 12 | ~838 / ~911 |
| `dense` | 30 | 1712 | 10 | ~614 / ~652 |
| `extreme` | 40 | 2933 | 6 | ~358 / ~371 |

ECC is always **L**. Every frame carries a CRC-32, so a misread frame is simply
dropped and becomes an erasure the fountain code already absorbs. Raising ECC
buys that tolerance a second time at 20–40% of the capacity.

## Fountain symbols

Symbols `< K` are systematic: a verbatim copy of one block. Symbols `>= K` are
repairs, covering a pseudorandom subset derived from
`splitmix32(sessionId ^ symbolIdx)` — nothing about the XOR set travels over the
wire, so both ends must run identical integer arithmetic. Degrees are uniform
over `1..K`; see the design document for why that was chosen by measurement.

Reliability target: reconstruction from **1.75 × K** received symbols under 30%
random erasure and 30% contiguous erasure, with at most 1 failure in 1000
trials.

## Encryption

```
key = PBKDF2-SHA256(passphrase.normalize('NFKC').trim(), salt, 600000) → AES-256-GCM
```

The metadata block is the GCM additional authenticated data. The whole
compressed payload is encrypted once, never per block: a repair symbol is the
XOR of several ciphertext blocks, so per-block nonces would make
fountain decoding depend on decryption and deadlock. A GCM authentication
failure is reported as a wrong key, distinct from corruption.

The wire 2 frame text is **not** encrypted and is not part of the AAD. It is a
public label; the passphrase protects the file, not the label.
