# Frame text (wire 2) — design

**Status:** approved for `1.0.0-rc.4`
**Date:** 2026-11-30
**Scope:** one feature branch; no merge to `dev` until the rc.4 soak passes.

## Intent

A person who points a normal QR scanner at a running sender currently gets a
screenful of binary. They do not learn that the moving code is a file transfer
or that it needs a receiver app.

Give every frame an optional human-readable prefix at **byte 0**. A generic
scanner then shows prose first and the XOR data after it. The prefix is also
the transfer's optional public note: it is deliberately outside encryption, so
it is readable without the passphrase.

The feature is opt-in per stream. No text produces a byte-identical wire 1
frame, so a no-text `1.0.0` stream remains readable by older receivers.

## Goals

- Readable UTF-8 text at offset 0 of every frame when supplied.
- Dynamic length, 1–100 UTF-8 bytes. The user pays only for what they use.
- 0 bytes → the current wire 1 frame, unchanged.
- The QR version and module density never change. Only `blockSize` shrinks.
- A receiver reads wire 1 and wire 2, forever.
- The library default is empty; the host or its user supplies the text.

## Non-goals

- Authentication or confidentiality of the text.
- A private message. The file payload is the private channel.
- A separate text-only frame, a side QR, or a sender-screen caption.
- QR alphanumeric mode or multiple QR segments. The frame stays one byte
  segment.
- Changing presets, ECC level, fountain coding, metadata, or crypto.

## Why this shape

| Alternative | Why it was rejected |
|---|---|
| Fixed 100-byte slot | Wastes up to 100 bytes per frame whenever the note is short. |
| Text in `StreamMeta` | App-only; a generic scanner never sees it. |
| Periodic text-only banner | Does not make every frame self-describing; a scanner must catch the right moment; camera re-locks on a size change unless carefully matched. |
| Text after the packet | The scanner shows binary first. |
| QR alphanumeric segment | Same displayed bytes, more encoder complexity, and it cannot carry lowercase prose. |
| Two QR symbols side by side | Does not survive a crop or a screenshot of one code. |

## Wire format

### Wire 1 (unchanged; emitted when the text is empty)

```text
header[16] | payload[blockSize] | crc32[4]
blockSize = qrCapacity(version) - 20
```

### Wire 2 (text present)

```text
text[n] | 0x00 | header[16] | payload[blockSize] | crc32[4]
                 ^ magic "QS" at n+1
n = 1..100
blockSize = qrCapacity(version) - 21 - n
```

The frame still fills the QR byte capacity exactly, so the QR version and
module count are unchanged.

- `version` = 2.
- `payloadLen` = `blockSize`.
- CRC-32 covers `text || 0x00 || header || payload` (every byte before the CRC).
- The first `0x00` is the terminator. UTF-8 text cannot contain `0x00` once
  controls are stripped. A decoder that treats the payload as a C string stops
  at the terminator and shows only the prose.
- The reader finds the first `0x00` at `n <= 100`, then requires `QS` at
  `n + 1`, exact length, CRC, and `payloadLen === blockSize`. A text that starts
  with `QS` is safe: the wire 1 parse fails on length or CRC and falls through.

## Cost

At the `fast` preset (QR v20, capacity 858):

| text bytes | blockSize | loss per frame | 1 MiB symbols |
|---|---|---|---|
| 0 | 838 | 0 (wire 1) | 1252 |
| 10 | 827 | 1.3% | ~1269 |
| 50 | 787 | 6.1% | ~1333 |
| 100 | 737 | 12.0% | ~1424 |

`MAX_SOURCE_BLOCKS` becomes `ceil((1 MiB + 256 + 16) / 737)` = 1424. The
receiver's bound must use the smallest legal block size, not the no-text one.

## Public API

```ts
createQrStreamWriter(data, {
  filename,
  preset,
  frameText?: string, // empty/undefined -> wire 1
});

writer.frameText;    // normalized text actually used ('' for wire 1)
writer.wireVersion;  // 1 | 2

MAX_FRAME_TEXT_BYTES; // 100
```

React: `QrStreamSender` gains `frameText?: string` and an optional text input.
Changing the text rebuilds the writer and restarts the stream, like the
passphrase. `QrStreamReader` does not need to expose the text; it is for other
scanners, not the app.

## Normalization

- Strip C0/C1 controls, bidi controls, line/paragraph separators; collapse
  whitespace; trim.
- Encode UTF-8; truncate to 100 bytes on a code-point boundary.
- Empty after normalization → wire 1.
- 100 means bytes, not code points. ASCII is recommended because a legacy
  decoder may read the frame as Latin-1.

## Security

- The text is public: anyone in the room, any screenshot, any recording.
- It is unauthenticated: not covered by GCM's AAD or the payload SHA-256. The
  frame CRC only proves the frame arrived intact.
- A host must present it as a label, never as a trusted instruction, and must
  not auto-open links. The library sanitizes controls and bidi; it cannot stop
  a host from writing a misleading message.
- The text is outside the passphrase. Do not put secrets in it.

## Compatibility

| Sender | Wire 1 receiver | Wire 2 receiver |
|---|---|---|
| no text | works | works |
| text | zero frames | works |

`1.0.0` reads both. A text stream is not readable by rc.3 or 0.2 receivers.
The feature ships in `1.0.0-rc.4`; after a one-week soak it becomes part of
`1.0.0`.

## Open risk

Some scanners classify a binary payload and show nothing, even when prose comes
first. The manual matrix (iPhone Camera, Google Lens, a ZXing app) decides
whether that is acceptable. The layout helps scanners that render raw bytes; it
cannot help one that refuses the payload.

## Verification

- Unit: normalization, v1/v2 codec round-trips, adversarial NUL positions,
  CRC coverage, block-size arithmetic for every preset and text length.
- Integration: v2 writer → v2 reader; v1 writer → v2 reader; v2 writer → frozen
  0.2 reader is rejected; no-text writer output is byte-identical to today.
- Fuzz: v2 decode never throws and bounds the parsed fields.
- Manual: three scanners, text lengths 10/50/100.
- Soak: rc.4 for one week before `1.0.0`.
