# qr-stream

Move a file between two devices with **no network, no pairing, no NFC, no
Bluetooth**. One screen animates a sequence of QR codes; the other device's
camera reads them and rebuilds the file. The demo uses JSON; the codec is
byte-agnostic.

This is a library plus a demo PWA. The codec is DOM-free and runs in Node
22.13+, so the reliability claims below are proven by tests rather than by
hoping.

- [How it works](#how-it-works)
- [Why it works](#why-it-works)
- [30-second sender](#30-second-sender)
- [Install the demo](#install-the-demo)
- [Install](#install)
- [Entry points](#entry-points)
- [Browser support](#browser-support)
- [Library API](#library-api)
- [React API](#react-api)
- [GIF module art](#gif-module-art)
- [Export a GIF](#export-a-gif)
- [Errors and recovery](#errors-and-recovery)
- [Offline checklist](#offline-checklist)
- [Presets](#presets)
- [Limits](#limits)
- [API reference](https://orozcoh.github.io/qr-stream/)
- [Examples](examples/)
- [Integration guide](docs/integration.md)
- [Migration from 0.2](docs/migration-0.2-to-1.0.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Threat model](docs/threat-model.md)
- [Performance](docs/performance.md)
- [Wire format](docs/wire-format.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Support](SUPPORT.md)
- [Release guide](docs/release.md)

## How it works

### The short version

A file is a message cut into equal-sized blocks. Each QR frame carries one block,
or a mixed block made by XORing several blocks together. The receiver photographs
whatever frames it can, in any order; once it has enough independent pieces, it
solves the original blocks, unpacks the file, and verifies it.

A useful analogy is a puzzle. The sender does not insist on a particular piece;
it shuffles numbered pieces and sometimes hands you a piece that is a blend of
several others. Missing a frame is not a failure, it is an erasure. Enough
independent pieces reconstruct the picture.

This is a one-way optical link: screen to camera. There is no network protocol,
no pairing, and no back channel. The sender loops until a human stops it.

### What a normal QR scanner sees

By default, each frame is a standard QR code (ISO/IEC 18004, byte mode, ECC L)
carrying a custom binary packet, not a URL or text:

```text
"QS" | version | flags | sessionId | symbolIdx | K | blockSize | payloadLen | payload | CRC-32
```

A normal phone scanner may detect the code and then show nothing useful, show
garbled text, or offer no action. `BarcodeDetector` is not enough: it exposes only
`rawValue` as a string, and a binary packet is not valid UTF-8. This repository
measured it finding a frame and returning an empty string. A decoder that returns
raw bytes, such as ZXing, can extract the packet.

If the sender sets `frameText`, the stream switches to **wire 2** and every frame
starts with up to 100 readable UTF-8 bytes before the binary:

```text
"QR Stream transfer — open the app" | 0x00 | "QS" | version | ... | CRC-32
```

Scanners that render raw bytes then show the prose first and the XOR data after
it. The label is public and unauthenticated, and it costs payload: at `fast`,
100 bytes is about 14% more frames. Empty text keeps the wire 1 layout
byte-for-byte, so a no-text stream remains readable by older receivers.

One packet is one symbol, not the file. The first frames carry the source blocks
(block 0 carries the metadata), but the rest of the payload is spread across later
frames. The receiver needs roughly **1.75 × K** independent symbols, in any order,
before it can finish. A scanner that expects one QR code to contain the whole
payload cannot do it.

### Can I write my own receiver?

Yes. The wire format is documented in [`docs/wire-format.md`](docs/wire-format.md);
the app is a reference implementation, not a gatekeeper. A compatible receiver
needs:

1. a QR decoder that returns raw bytes (ZXing, zxing-cpp, ...);
2. the packet parser and CRC-32 validation;
3. a session lock and deduplication by `symbolIdx`;
4. the fountain decoder — systematic LT symbols, uniform degree `1..K`, subsets
   derived from `splitmix32(sessionId ^ symbolIdx)`; peeling, then Gaussian
   elimination over GF(2) when peeling stalls;
5. reassembly, metadata parsing, gzip, optional AES-GCM, and SHA-256 verification.

The PRNG and degree distribution must match exactly; the crypto is standard. Or
depend on `@orozcoh/qr-stream` and get the reader for free. A different sender also
works if it emits the same wire format.

### The file's journey

Sender:

```text
file bytes
  → gzip (only if it shrinks the payload)
  → AES-256-GCM (only when a passphrase is given)
  → varint(metaLen) ‖ metadata ‖ wire bytes
  → K equal blocks of blockSize
  → systematic LT symbols: 0..K−1 raw, K.. XOR combinations
  → packet: header ‖ payload ‖ CRC-32 (wire 1)
            or text ‖ 0x00 ‖ header ‖ payload ‖ CRC-32 (wire 2)
  → QR byte mode, fixed version, ECC L
  → screen at the preset's fps
```

Receiver:

```text
camera frames
  → ZXing raw bytes
  → packet parse + CRC gate (bad frames become erasures)
  → session lock + dedupe
  → fountain decode (peeling / GF(2) elimination)
  → assemble K blocks
  → metadata + wire bytes
  → AES-GCM decrypt (wrong passphrase is a retry, not a rescan)
  → gunzip
  → SHA-256 + plainLen check
  → file
```

The metadata lives inside block 0, so it costs no extra frames. It contains the
filename, original and compressed lengths, SHA-256, and — when encrypted — the
PBKDF2 salt, AES-GCM nonce, and iteration count.

### The technical stack

| Layer | What is used |
| --- | --- |
| Optical transport | Screen → camera; no network, pairing, NFC, or Bluetooth |
| QR code | ISO/IEC 18004 byte mode; `qrcode-generator`; versions 20–40; ECC L; one fixed version per stream |
| Framing | 16-byte header (`QS` magic, session, symbol index, K, block size); optional 1–100-byte text prefix (wire 2); CRC-32 (IEEE 802.3) per frame |
| Fountain code | Systematic Luby Transform; `splitmix32`; degree uniform over `1..K`; GF(2) peeling + Gaussian elimination; ~1.75× overhead |
| Compression | gzip / DEFLATE through `CompressionStream` and `DecompressionStream`; only when smaller |
| Encryption | AES-256-GCM; the compressed payload is encrypted once, not per block |
| Key derivation | PBKDF2-HMAC-SHA-256, 600,000 iterations, 16-byte salt |
| Nonce and tag | 12-byte GCM nonce, 16-byte tag; the metadata block is authenticated as AAD |
| Integrity | SHA-256 of the original bytes plus the `plainLen` check |
| Decoder | `zxing-wasm` (optional peer); raw bytes only; `BarcodeDetector` is unsuitable |
| Runtime | PWA + service worker, HTTPS camera, Web Crypto, `CompressionStream`; React 18/19 for the components |
| Optional GIF art | WebCodecs `ImageDecoder`; `createImageBitmap` static fallback; per-module RGBA with a luminance clamp |

The exact packet layout, metadata fields, and receiver bounds are in
[`docs/wire-format.md`](docs/wire-format.md). Presets and capacities are in
[Presets](#presets); the transfer budgets are in [Limits](#limits).

### Encryption and integrity

```text
key = PBKDF2-SHA-256(passphrase.normalize('NFKC').trim(), salt, 600000) → AES-256-GCM
```

The metadata block is GCM additional authenticated data, so changing the filename,
lengths, hash, salt, or nonce fails decryption instead of silently changing what
the receiver displays or saves. The whole compressed payload is encrypted once,
because a repair symbol is the XOR of several ciphertext blocks; per-block nonces
would make fountain decoding depend on decryption and deadlock. Decryption happens
after the fountain has reassembled the ciphertext. A wrong passphrase is reported
as a wrong key and can be retried without rescanning; SHA-256 is the final
correctness gate. The optional frame text is **not** encrypted: it is a public
label, outside the AAD and outside the passphrase.

Encryption protects against a bystander recording the screen. It does not protect
against a weak spoken passphrase (a three-word phrase is crackable offline), does
not authenticate the sender, and has no forward secrecy. The full threat model is
in [`docs/threat-model.md`](docs/threat-model.md).

### What this is not

- Not a network protocol: there is no connection, handshake, or back channel.
- Not DRM: the wire format is open; anyone can implement a compatible receiver.
- Not a backup tool: one file per transfer, no resume, no history, no chat.
- Not confidential without a passphrase; a screen is visible to anyone in the room.

## Why it works

A sequential loop of QR codes has to land **every** frame: miss frame 7 because
of a specular highlight and the transfer never completes. Instead this uses a
**systematic Luby Transform fountain code**. The sender emits block 0, block 1,
… then endless XOR combinations. The receiver collects whatever it catches, in
any order, and finishes once it has enough independent symbols. Missing frames
are just erasures.

Consequences worth knowing:

- There is **no back channel**. The receiver cannot tell the sender anything.
  The sender loops forever; the human in the room decides when to stop it.
- The receiver shows an absolute rate (`frames/s`) rather than comparing to the
  sender, because both people are standing next to each other.
- Failing to finish is not a failure state — it means "keep pointing".

Payload limits are split by what they bound: up to **8 MiB of raw input**,
**1 MiB on the compressed wire**, and **8 MiB decoded** on the receiving side.
Typical JSON compresses 3–8×, so the common case transfers in a few seconds.

## 30-second sender

```bash
npm install @orozcoh/qr-stream
```

```ts
import { createQrStreamWriter } from '@orozcoh/qr-stream';
import { renderQrStream } from '@orozcoh/qr-stream/browser';

const canvas = document.querySelector('canvas')!;
const file = document.querySelector<HTMLInputElement>('input[type=file]')!.files![0]!;

const writer = await createQrStreamWriter(new Uint8Array(await file.arrayBuffer()), {
  filename: file.name,
  preset: 'balanced', // 'fast' | 'balanced' | 'dense' | 'extreme'
});

const controller = renderQrStream({ writer, canvas });
controller.play();
// controller.stop() clears the last frame and releases the iterator.
```

Give the canvas a fixed-size parent; the renderer snaps to an integer module
scale and does not want a CSS width fighting it. The receiver needs a browser,
a camera, and the optional decoder:

```ts
import { createQrStreamReader } from '@orozcoh/qr-stream';
import { readQrStream } from '@orozcoh/qr-stream/browser';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

const reader = createQrStreamReader();
const decode = await createZXingDecoder({ wasmUrl });
const camera = await readQrStream({ video, decode });

camera.onSymbol((bytes) => reader.add(bytes));

// After every block has arrived:
const result = await reader.result(); // { data, meta } | null
```

Run the three working examples locally with `pnpm examples:build`, or read
[`examples/`](examples/) for the minimal sender, minimal receiver, and React
hooks pages.

## Install the demo

```bash
pnpm install
pnpm build          # library: dist/
pnpm demo:build     # demo PWA: demo/dist/
pnpm demo:preview   # serve over http://localhost:4173
```

To use it across two real devices, deploy `demo/dist/` to any static host over
**HTTPS** (or serve it on `localhost`). That one visit is required: `getUserMedia`
needs a secure context, and the service worker has to cache the app before the
two devices are allowed to be offline.

## Install

```bash
npm install @orozcoh/qr-stream
```

The codec entry has no dependencies. The React entry needs React 18 or newer,
the decoder needs `zxing-wasm` (see [Decoders](#decoders)), and GIF export needs
`gifenc` as an optional peer. None are installed for you, so a project that only
encodes ships none of them.

## Entry points

| Import | What it gives you | Runtime |
| --- | --- | --- |
| `@orozcoh/qr-stream` | Writer, reader, gzip helpers, errors, limits, and types. | Node 22.13+, browser, worker |
| `@orozcoh/qr-stream/browser` | `renderQrStream`, `readQrStream`, camera controller. | Browser main thread (DOM, canvas, camera) |
| `@orozcoh/qr-stream/qr` | `packetToMatrix`, `qrCapacity`, `matrixToRGBA`, `matrixToArtRGBA`, `createQrStreamFrames`. | Node, browser, worker; no DOM |
| `@orozcoh/qr-stream/gif` | `createGifArt`, the GIF module-art decoder. | Browser main thread; needs `document` and `ImageDecoder`/`createImageBitmap` |
| `@orozcoh/qr-stream/gif-export` | `encodeGif`, `encodeQrStreamGif`; returns GIF bytes. | Node, browser, worker; no DOM |
| `@orozcoh/qr-stream/react` | `QrStreamSender`, `QrStreamReceiver`, hooks, `ErrorText`, strings. | Browser main thread (React; SSR render only) |
| `@orozcoh/qr-stream/browser/zxing` | `createZXingDecoder`, the optional decoder. | Browser (camera path; WASM) |

The root entry is DOM-free and runs in Node 22.13+. Only `/browser/zxing` imports
`zxing-wasm`, and only `/gif-export` imports `gifenc`, so a sender-only bundle
ships neither. `/gif-export` is safe to run in a worker; `/gif` is not. See the
[integration guide](docs/integration.md#1-choose-an-entry-point) for choosing
between the packaged components, the hooks, and the headless controller.

## For agents

The package ships [`AGENTS.md`](AGENTS.md) and a portable skill at
[`skills/qr-stream/SKILL.md`](skills/qr-stream/SKILL.md). Point a coding agent at
`node_modules/@orozcoh/qr-stream/AGENTS.md` before asking it to integrate the
library.

## Browser support

| Platform | Supported |
| --- | --- |
| Desktop Chrome, Edge, Firefox, Safari | Current evergreen releases. |
| iOS Safari | 16.4 and newer. |
| Chrome Android | 120 and newer. |
| Node.js | 22.13 and newer for the core, `/qr`, and `/gif-export` entries (no DOM). |

The core needs `CompressionStream`, `DecompressionStream`, and `crypto.subtle`.
A missing capability fails with `UNSUPPORTED_RUNTIME` and recovery
`upgrade-browser`, never a raw DOM exception. The camera path additionally needs
a secure context (HTTPS or `localhost`). `BarcodeDetector` is not a supported
decoder: it returns text, and a packet is binary. See [Decoders](#decoders).

GIF module art animates where `ImageDecoder` exists (Chrome/Edge 94+, Firefox 133+
desktop, Safari/iOS 27.3+). Everywhere else it falls back to the GIF's first
frame via `createImageBitmap`, so the upload still produces a static coloured
code. If neither API exists, the sender uses the plain code; it never fails the
transfer because of art. Art is decoded on the main thread today: `/gif` needs a
`document`, and `gifArtSupport()` reports `none` in a worker. `/gif-export` is
DOM-free and worker-safe, but encoding is CPU-heavy; for a large export, run it
in a worker so the page stays responsive.

## Version compatibility

| Version | Status | React peer | Wire compatibility |
| --- | --- | --- | --- |
| `1.0.0-rc.6` | Current validation candidate (`next`; not `latest`) | `>=18` | Wire 1 (no frame text) and wire 2 (with frame text). Wire 1 interops with rc.5/rc.4/rc.3/rc.2/rc.1/`0.2.0`; wire 2 requires rc.4 or newer. |
| `1.0.0-rc.5` | Previous pre-release | `>=18` | Wire 1 (no frame text) and wire 2 (with frame text). Wire 1 interops with rc.4/rc.3/rc.2/rc.1/`0.2.0`; wire 2 requires rc.4 or newer. |
| `1.0.0-rc.4` | Previous pre-release | `>=18` | Wire 1 (no frame text) and wire 2 (with frame text). Wire 1 interops with rc.3/rc.2/rc.1/`0.2.0`; wire 2 requires rc.4 or newer. |
| `1.0.0-rc.3` | Previous pre-release | `>=18` | Wire 1 only; same as rc.2, rc.1 and `0.2.0`. |
| `1.0.0-rc.2` | Previous pre-release | `>=18` | Wire 1 only; same as rc.3, rc.1 and `0.2.0`. |
| `0.2.0` | Registry `latest` until `1.0.0` ships | `>=19` | Reads 1.0 wire 1 plaintext ≤1 MiB; encrypted streams are not readable by `0.1.x`. |

`1.0.0-rc.6` is the current release candidate, published for consuming-app and
device validation. It is published under the `next`
dist-tag; `npm install @orozcoh/qr-stream` still resolves `latest` to `0.2.0`
until `1.0.0` is published. The notes are the
[`1.0.0-rc.6` changelog section](CHANGELOG.md#100-rc6--2026-12-02), and the
release procedure is in [docs/release.md](docs/release.md). The intermediate
internal milestones never reached npm.

`1.0.0-rc.6` reads wire 1 and wire 2. A no-text stream is wire 1 and keeps the
compatibility described in [Limits](#limits): it is readable by a `0.2.0`
receiver when the plaintext is at most 1 MiB, for encrypted and unencrypted
transfers alike. A stream with `frameText` is wire 2 and requires rc.4 or newer.
The encryption format did not change, but 0.2's 1 MiB plaintext cap still
applies to any encrypted stream it receives. Set
`limits: { maxInputBytes: 1024 * 1024 }` on the sender if every transfer must
stay readable by an older device. See
[Limits and version compatibility](docs/integration.md#5-limits-and-version-compatibility).

`0.2.0` authenticates the metadata block of an encrypted transfer with AES-GCM
additional authenticated data. A `0.2.0` receiver cannot decrypt a `0.1.x`
encrypted stream, and a `0.1.x` receiver cannot decrypt a `0.2.0` encrypted
stream; update both devices before a transfer. Unencrypted streams are
unaffected.

## Library API

```ts
import { createQrStreamWriter, createQrStreamReader } from '@orozcoh/qr-stream';

const writer = await createQrStreamWriter(bytes, {
  filename: 'report.json',
  preset: 'balanced',          // 'fast' | 'balanced' | 'dense' | 'extreme'
  passphrase: 'optional',      // omit for a clear transfer
  frameText: 'optional',       // public label at the start of every frame; wire 2
});

writer.k;            // number of source blocks
writer.blockSize;    // bytes per frame
writer.version;      // QR version the preset encoded into every packet
writer.wireVersion;  // 1 without frame text, 2 with it
writer.frameText;    // normalized label actually carried ('' on wire 1)
writer.wireBytes;    // compressed body before encryption; equals meta.wireLen
writer.payloadBytes; // varint + metadata + wire body (and GCM tag when encrypted)
writer.packets();    // infinite async generator of packet bytes (low-level use)
```

```ts
import { createQrStreamReader } from '@orozcoh/qr-stream';

const reader = createQrStreamReader();
reader.add(packetBytes);      // 'accepted' | 'duplicate' | 'stale-session' | 'invalid'
reader.progress();            // { solved, k, received } — received counts distinct symbols
reader.sessionId();           // locks to the first stream it sees
reader.streamInfo();          // { wireVersion, encrypted, frameText } | null
// streamInfo is available after the first accepted frame. frameText is the
// public label from that frame ('' on wire 1); it is not authenticated.

const result = await reader.result('optional passphrase');
// null until complete, else { data: Uint8Array, meta: StreamMeta }
// The verified result is memoized: repeated calls return the same array, so
// treat it as read-only.
// throws WrongKeyError for a bad passphrase — retry without rescanning
```

Rendering and capture live behind their own entry points:

```ts
import { packetToMatrix, matrixToRGBA, qrCapacity } from '@orozcoh/qr-stream/qr';
import { renderQrStream, readQrStream, quantizeFps } from '@orozcoh/qr-stream/browser';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';

const canvas = document.querySelector('canvas')!;
const controller = renderQrStream({ writer, canvas });
controller.play();
// controller.stop() clears the last frame and releases the iterator
```

## React API

```tsx
import { QrStreamSender, QrStreamReceiver } from '@orozcoh/qr-stream/react';

// The hook calls this factory each time it opens the camera; defining it once
// keeps the option stable instead of allocating a new function per render.
const createDecoder = () => createZXingDecoder({ wasmUrl: '/assets/zxing_reader.wasm' });

<QrStreamSender
  title="Share a file"                     // heading, default "qr-stream"
  accept=".json"                           // optional; omitted accepts any file
  maxBytes={512 * 1024}                    // optional tighter cap
  limits={{ maxInputBytes: 1024 * 1024 }}  // optional tighter budget
  frameText="QR Stream transfer — open the app" // optional public label; wire 2
  active={isOpen}                          // stop when a modal closes; keep the form
  strings={{ start: 'Start' }}             // any label is translatable
  formatError={(error) => t(`error.${error.code}`)}
/>

<QrStreamReceiver
  decoder={createDecoder}
  enabled={isOpen}                         // release the camera when closed
  formatError={(error) => t(`error.${error.code}`)}
  onComplete={(data, filename) => save(data, filename)}
/>
```

Every visible label comes from `strings` (`Partial<QrStreamStrings>`, defaults in
`DEFAULT_QR_STREAM_STRINGS`) and uses `{placeholder}` templates, so one prop
translates the whole component. `formatError` receives the typed error, so a
host maps `error.code` to a translated sentence instead of matching on English
messages. `useQrStreamReader()` returns `streamInfo` after the first frame, so a
custom layout can show the public label and the encrypted state before the file
finishes; the packaged receiver does this by default.

Both components are self-contained: they paint their own background, centre
themselves, and carry no page-level assumptions, so dropping one into a modal
is the intended use. Styles are injected once, every rule sits inside
`:where()` (zero specificity), and colours are `--qrs-*` custom properties — so
a host restyles them with an ordinary selector instead of fighting back:

```css
.qrs { --qrs-accent: #6366f1; --qrs-bg: #0b1120; }
```

`accept` is enforced, not just declared: the attribute only filters the native
picker, so drag-and-drop and "All files" are checked in code and refused with a
specific message.

The receiver shows its camera picker only when the device reports more than one
camera, and always offers a one-tap "switch camera" over the preview. On Android
where several rear modules are advertised, the wrong one frequently will not
focus close enough to scan — that button is the fix.

The receiver always shows the password field, with an `optional` placeholder.
An encrypted transfer prompts `Enter file password`; the same field stays visible
through retries, and a wrong key adds the mismatch warning without hiding it.

Hooks, when you want your own layout:

```ts
useQrStreamWriter({ data, filename, preset, passphrase, limits }) // { writer, error, pending }
useQrStreamReader({ passphrase, limits })                         // { progress, solveRate, result, needsPassphrase, wrongKey, stale, error, add, retryKey, reset }
useCameraReader({ deviceId, onSymbol, createDecoder, enabled })   // { videoRef, devices, start, stop, error, ... }
```

All three report failures as a typed `QrStreamError | null`; branch on
`error.code` and `error.recovery` rather than matching a message. `enabled`
defaults to `true` and closes the camera when it turns `false`, while manual
`start()`/`stop()` let a host drive the lifecycle itself. Torch is deliberately
not exposed: the sender is a screen, so a torch adds glare. Use
`applyConstraints(...)` for advanced platform-specific needs.

`videoRef` is typed as `QrVideoRef`, a plain `{ current: HTMLVideoElement | null }`
that is assignable to both React 18 and React 19 refs without a cast.

## GIF module art

`QrStreamSender` can paint each module from an animated GIF. The packet stream
does not change: the receiver has no idea a GIF is involved.

```tsx
<QrStreamSender art />
// GIF picker + clamp, duotone, and keep-patterns controls

<QrStreamSender art={{ gif: '/stamp.gif' }} />
// same, with a default GIF

<QrStreamSender art={{ gif: '/stamp.gif', controls: false, clamp: 0.6, duotone: true }} />

// Controlled settings for a host-rendered control panel:
const [settings, setSettings] = useState({
  clamp: 0.6,
  duotone: true,
  keepFunctionPatternsBlack: true,
});
<QrStreamSender
  art={{ gif: '/stamp.gif', controls: false, settings, onSettingsChange: setSettings }}
/>
```

Smooth playback is the only mode: the QR matrix holds for each packet while the
GIF keeps its own frame clock, so colours move at the GIF's pace instead of the
stream's. Component defaults are clamp 20% (range 10–70), duotone off, and
finder/timing patterns black; the demo starts at 60% with duotone on. Without a
selected GIF the sender streams the normal plain code. The picker keeps the GIF
on the sender's device; nothing is transmitted.

For a user-uploaded GIF, `art` without a `gif` source is the intended path. The
panel validates type and size (20 MiB default, `maxGifBytes` to change), shows
when a GIF is static or truncated, and offers Remove GIF. On browsers without
`ImageDecoder` the first frame is shown via `createImageBitmap`; on browsers
with neither, the sender reports the error and can still send the plain code.

The low-level path:

```ts
import { createGifArt } from '@orozcoh/qr-stream/gif';
import { renderQrStream } from '@orozcoh/qr-stream/browser';

const art = await createGifArt('/stamp.gif', { size: writer.version * 4 + 17 });
const controller = renderQrStream({ writer, canvas, art });
controller.setArtOptions({ maxDarkLuma: 0.6, duotone: true });
```

`createGifArt` caches up to 240 frames or 32 MB at module resolution and returns
`animated`/`truncated` alongside the frames. `frameDurationsMs` is the per-frame
timing, so a host can serialize or replay the art without guessing. `maxFrames`
and `maxSourceBytes` (20 MiB default) tighten the caps; on mobile, consider
`maxFrames: 120` and a 5–10 MiB source cap. A URL source must be reachable and
CORS-enabled; a `Blob`/`File` needs no network, which is what the picker uses.
The dark clamp guarantees contrast; above ~40% the page marks it risky, and a
camera receiver may start dropping frames. `matrixToArtRGBA` is exported from
`/qr` for hosts with their own frame source. Art decoding is main-thread only in
this release; `gifArtSupport()` returns `none` in a worker.

## Export a GIF

`@orozcoh/qr-stream/gif-export` writes the same packets as the live sender into
a finite GIF. It is DOM-free and runs in Node, a worker, or a browser. Install
the optional encoder peer:

```bash
npm install gifenc
```

The demo wires this into its **Send** panel as a single **Download GIF** action.
It exports the full transfer (`K + 25%` frames at 10 fps), reads the sender's
current writer, art, and mapping settings through `QrStreamSender`'s
`createExportSnapshot()` ref, and downloads the result. The exported GIF
therefore matches the live preview. The demo starts at 60% dark clamp with
duotone enabled, hides the idle sender stage until **Start stream**, and shows
the File and GIF art pickers side by side with a red X / green tick and a small
filename underneath. `createExportSnapshot()` returns live writer/art objects,
not structured-cloneable data; a worker export needs the input and art source
passed separately. Encoding is synchronous CPU work, so a large export should
run in a worker; the demo keeps its example simple and runs on the main thread.

A preview loop with the current art settings:

```ts
import { createQrStreamWriter } from '@orozcoh/qr-stream';
import { createGifArt } from '@orozcoh/qr-stream/gif';
import { encodeQrStreamGif } from '@orozcoh/qr-stream/gif-export';

const writer = await createQrStreamWriter(bytes, {
  filename: 'report.json',
  preset: 'balanced',
});
const art = await createGifArt('/stamp.gif', {
  size: writer.version * 4 + 17,
});

const preview = await encodeQrStreamGif({
  writer,
  art,
  artOptions: { maxDarkLuma: 0.4, duotone: true },
  durationSeconds: 8,
  fps: 10,
  scale: 4,
});
```

`alignArtLoop` defaults to true. The exporter extends the frame count to the next
whole art period, so the GIF loops without an art discontinuity; `durationSeconds`
and `frames` are minimums. The result reports `frameCount`, `durationMs`,
`artLoops`, and `alignedToArt`. Set `alignArtLoop: false` for an exact duration
and a hard cut.

`encodeQrStreamGif` is DOM-free and safe in a worker, but it does not yield to
the event loop. A full-transfer export can block the main thread for seconds;
run it in a worker when the page must stay responsive.

A transfer loop uses the source symbols plus a repair margin. Use `1.25 × K` for
a looping GIF or `1.75 × K` when the viewer may play it once:

```ts
const transfer = await encodeQrStreamGif({
  writer,
  frames: Math.ceil(writer.k * 1.25),
  fps: 10,
  scale: 4,
});
```

Plain frames use a fixed two-colour palette and are the most reliable. Art is
quantized to 256 colours. `maxBytes` defaults to 64 MiB and `maxFrames` to
10,000; both reject before returning an oversized result.

The bytes are yours to download:

```ts
const blob = new Blob([preview.bytes], { type: 'image/gif' });
const url = URL.createObjectURL(blob);
const link = Object.assign(document.createElement('a'), {
  href: url,
  download: 'report.gif',
});
link.click();
setTimeout(() => URL.revokeObjectURL(url), 1000);
```

Show the GIF at 100% / actual size. Chat previews and image resamplers can blur
the modules. A GIF is a recording: if the transfer is unencrypted, anyone with
the file can recover the payload, so encrypt sensitive transfers first.
`createQrStreamFrames` from `/qr` yields finite, timed RGBA frames for APNG,
video, or a custom encoder; `encodeGif` accepts any frame iterable.

## Errors and recovery

Every branchable failure is a `QrStreamError` with a stable `code` and a
`recovery` hint. Messages are human-readable and may change; branch on the code,
not the English. `isQrStreamError(value)` narrows an unknown caught value.

| Situation | Code | Recovery |
| --- | --- | --- |
| Raw file over the input budget | `INPUT_TOO_LARGE` | `change-input` |
| Compressed body over the wire budget | `WIRE_TOO_LARGE` | `change-input` |
| Decompressed result over the reader budget | `DECODED_TOO_LARGE` | `none` |
| Camera permission refused | `CAMERA_PERMISSION_DENIED` | `grant-permission` |
| No camera / camera busy / constraints refused | `CAMERA_NOT_FOUND`, `CAMERA_IN_USE`, `CAMERA_CONSTRAINTS_FAILED` | `change-camera` |
| Decoder failed to load or read frames | `DECODER_FAILED` | `retry` |
| GIF art failed to load / decode | `ART_LOAD_FAILED`, `ART_DECODE_FAILED` | `retry`, `change-input` |
| Missing `CompressionStream`, Web Crypto, or both GIF decoders | `UNSUPPORTED_RUNTIME` | `upgrade-browser` |
| Wrong passphrase | `WRONG_PASSPHRASE` | `retry-passphrase` |

A wrong passphrase is a retry, not a rescan: the reader keeps the assembled
ciphertext, and `useQrStreamReader` exposes `wrongKey`/`retryKey(next)`.
`QrStreamReceiver` renders the unlock flow for you.

```ts
import { isQrStreamError } from '@orozcoh/qr-stream';

try {
  await something();
} catch (cause) {
  if (isQrStreamError(cause)) report(cause.code, cause.recovery);
  else throw cause;
}
```

`formatError(error)` maps the typed error to a translated sentence. The full
code catalog is in the
[integration guide](docs/integration.md#6-error-handling); symptom-by-symptom
fixes are in [troubleshooting](docs/troubleshooting.md).

## Decoders

The package ships **no** decoder. `readQrStream` takes one:

```ts
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';

const decode = await createZXingDecoder({ wasmUrl: '/assets/zxing_reader.wasm' });
await readQrStream({ video, decode });
```

`zxing-wasm` is an **optional peer dependency**, so a project that only encodes
(or only uses the sender) never installs it. `@orozcoh/qr-stream/browser` itself imports
no QR library; only `@orozcoh/qr-stream/browser/zxing` does. If you forget to install the
peer, the bundler fails at build time naming the package.

`wasmUrl` is required, and there is no CDN fallback: the decoder loads from the
asset you name or the transfer does not work. That is what makes the offline
PWA honest — see the [integration guide](docs/integration.md#4-offline-pwa-checklist).

`createZXingDecoder` is the only decoder provided. That is a deliberate
decision, and the interface above is what keeps it a decision rather than a
lock-in: adding another decoder later is purely additive.

What we know, separated by how we know it:

- **Measured:** `BarcodeDetector` cannot carry this stream. Against a real
  packet it reports `found: 1` and returns an empty `rawValue`, because a
  packet is binary by construction (magic, u32 fields, CRC) and its only
  output is text. An ASCII payload round-trips through the same pipeline
  byte-perfect, so the detector works — the format does not fit.
- **Believed, not measured:** jsQR (~40 KB gzipped, binary-safe via
  `binaryData`) is weaker than ZXing on dense codes at 10-15 fps, and it has
  had no release since 2019. We have not benchmarked it against this
  project's frames, so treat that as an expectation rather than a finding.
- **Structural:** the decoder is injected, so swapping one in a project that
  needs smaller output costs an import, not a fork.
`BarcodeDetector` — the built-in alternative, and free of bytes — exposes its
result as `rawValue`, a **string**. Measured against a real packet in Chrome:
the detector finds the code and returns an empty string, because a packet is
binary by construction (magic, u32 fields, CRC). An ASCII payload round-trips
byte-perfect through the same pipeline, so the detector works; it just cannot
carry our format. A text-safe encoding would fix it at roughly 33% of the QR
capacity, which is not a trade worth making silently.

## Offline checklist

The failure this prevents is specific: the app loads from cache, the decoder
cannot load the WASM, and `start()` records `DECODER_FAILED` **before the camera
opens**. Work through this once, in the room, before the airgap.

- [ ] **Serve a secure context.** `getUserMedia` needs HTTPS or
      `localhost`/`127.0.0.1`. Load the app once online and install it before the
      devices go offline.
- [ ] **Emit the WASM on your own origin.** Import
      `zxing-wasm/reader/zxing_reader.wasm?url` and pass that URL to
      `createZXingDecoder({ wasmUrl })`. There is no CDN fallback.
- [ ] **Precache it.** `vite-plugin-pwa` will not include a `.wasm` from
      `node_modules` unless `workbox.globPatterns` includes `**/*.wasm`; the
      asset must also fit `workbox.maximumFileSizeToCacheInBytes`.
- [ ] **Allow WASM compilation in CSP.** Add `script-src 'self'
      'wasm-unsafe-eval'` (not the broader `'unsafe-eval'`) and keep
      `Permissions-Policy: camera=(self)`.
- [ ] **Verify the built service worker.** `grep -o 'zxing_reader[^"]*'
      dist/sw.js` must show the hashed asset. An empty result means the glob is
      wrong and the receiver will fail offline.
- [ ] **Test with networking off.** Relaunch from the home screen in airplane
      mode (not just Wi-Fi off) and complete a transfer. This is the only check
      that proves the asset was precached.

The full snippets and the two-device test script are in the
[integration guide](docs/integration.md#4-offline-pwa-checklist). If something
fails, start with
[troubleshooting](docs/troubleshooting.md#decoder_failed-or-offline-wasm).

## Presets

| Preset | QR version | Bytes/frame | Default fps | Blocks for 1 MiB |
|---|---|---|---|---|
| `fast` | 20 | 838 | 15 | ~1252 no text / ~1424 with 100 B text |
| `balanced` | 25 | 1253 | 12 | ~838 / ~911 |
| `dense` | 30 | 1712 | 10 | ~614 / ~652 |
| `extreme` | 40 | 2933 | 6 | ~358 / ~371 |

All presets use error-correction level **L**. Every frame carries a CRC-32, so a
misread frame is dropped and becomes an erasure the fountain code absorbs;
raising ECC pays for that tolerance twice.

The demo quantises the requested frame rate to a divisor of the display refresh
rate, because a code shown for a non-integer number of refreshes gets captured
mid-switch as blur.

## Performance

Measured numbers, method, and caveats live in
[docs/performance.md](docs/performance.md). In short: preparing a payload is a
one-time cost dominated by compression and hashing (plus PBKDF2 when
encrypting), painting is dominated by QR matrix encoding rather than RGBA
expansion, and camera decode is not the bottleneck at the supported presets on
the reference machine. CI enforces absolute ceilings for the writer, fountain,
renderer, reader, and decoder, with a tighter local 20% guardrail; bundle sizes
are gated separately by `pnpm check:size`. Those are budgets, not promises for
every phone or runner.

## Runtime requirements

The core needs `CompressionStream` and `crypto.subtle`; Node 22.13+ or any
current browser. The React entry needs React 18 or newer. The decoder needs
`zxing-wasm`, installed separately.

## Testing

```bash
pnpm test          # DOM-free suite
pnpm typecheck
pnpm build
pnpm demo:build
pnpm examples:build
pnpm docs:build
```

The highest-value test is `tests/loopback.test.ts`: it rasterises real packets
and decodes them with the same decoder the receiver uses. No camera
involved. Density bugs are silent until a camera is pointed at them, so this
runs in the suite.

## Deploy

The demo is a static bundle served by a Worker with no script — Cloudflare
serves the assets directly, so requests for the app cost nothing.

```bash
pnpm demo:build          # -> demo/dist
pnpm deploy:dry          # validate config + asset resolution, uploads nothing
pnpm deploy              # local wrangler deploy, needs credentials
```

`wrangler.jsonc` pins `workers_dev: false`, so the only origin is
`qr-stream.digitalerror.xyz`. That matters for a PWA: an installed app is
scoped to its origin, so leaving a `*.workers.dev` URL alive would give you two
independent installs and two independent caches of the same app.

### Prerequisites, once

1. The `digitalerror.xyz` zone must be active on the same Cloudflare account.
2. `qr-stream.digitalerror.xyz` must **not** already have a CNAME — Cloudflare
   refuses a Custom Domain over an existing record. Delete it in DNS first.
3. Create an API token with:
   - Account → **Workers Scripts: Edit**
   - Zone → **Workers Routes: Edit**
   - Zone → **DNS: Edit** (the custom-domain attach writes DNS and a certificate)

   Store the token and account id as **`production` environment secrets**
   (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`), not repository secrets.
   Repository/org secrets are readable by same-repo PR workflows, including a
   PR-edited `verify.yml`; `environment: production` does not scope a repository
   secret. In the repository settings, create the `production` environment and
   restrict it to `main` (and no attacker-controlled tags).

   If you would rather not give CI DNS rights, attach the domain once in the
   dashboard (*Settings → Domains & Routes → Add → Custom Domain*) and delete
   the `routes` entry from `wrangler.jsonc`; then `Workers Scripts: Edit` alone
   is enough. That also removes the zone DNS write from the credential.

### Continuous deployment

Verification and deployment are separate workflows:

- **`.github/workflows/verify.yml`** runs on pull requests only, with no
  credentials: install, typecheck, test, build the library, build the demo.
- **`.github/workflows/deploy.yml`** runs on pushes to `main` and manual
  dispatch: the same verification, then `pnpm exec wrangler deploy` using the
  lockfile-pinned Wrangler. The job declares the `production` environment;
  store the Cloudflare credentials as environment secrets and restrict that
  environment to `main`. The environment rule, not the workflow text, is what
  keeps a branch-pushed copy of the file from reading the credentials. Manual
  dispatch is main-gated.

The deploy job fails if the live site is missing
`Permissions-Policy: camera=(self)`, `Content-Security-Policy`, or
`Strict-Transport-Security`, or if the served `index.html` does not reference
the asset hash that was just built.

There are no preview deployments. A `wrangler versions upload` preview keeps
every version in the account; each `deploy` instead replaces the last one, so
only one version is ever live.

### After the first deploy

Open `https://qr-stream.digitalerror.xyz` on each device once and install it.
That single visit is what caches the app and the WASM decoder; after it, the
devices work with no network at all.

## Release

Release candidates publish to the `next` dist-tag, never `latest`. Every step
is behind an auth preflight (`gh` must be the repo owner and `npm whoami` must
succeed):

```bash
pnpm release:check          # read-only: auth, branch, sync, version, tag, npm, release
pnpm release:prepare 1.0.0  # explicit target; bumps package.json/changelog in a PR
pnpm release:signed         # version from package.json; signed via GitHub Actions
```

`release:signed` reads `package.json`, infers the dist-tag (`next` for a
prerelease, `latest` for stable; override with `--tag`), dispatches
`publish.yml`, waits for the CI stage and your npm 2FA approval, then tags,
creates the GitHub release, marks RCs pre-release, and smoke-tests. It never
publishes locally.

Manual CI staging is still available:

```bash
VERSION=$(node -p "require('./package.json').version")
gh workflow run publish.yml --repo orozcoh/qr-stream --ref main \
  -f version="$VERSION" -f dist_tag=next -f dry_run=true
gh run watch --repo orozcoh/qr-stream
gh workflow run publish.yml --repo orozcoh/qr-stream --ref main \
  -f version="$VERSION" -f dist_tag=next -f dry_run=false
pnpm release:publish --resume --expect-head <staged commit>   # tag, GitHub release, smoke test
```

A local upload is the unsigned alternative, with no provenance attestation:
`pnpm release:publish --tag next --yes`. Never omit `--tag next` for an RC.

The full procedure — the authoritative CI gate, the `publish.yml` provenance
path, the demo deploy, and rollback — is in [docs/release.md](docs/release.md).
Publishes from `.github/workflows/publish.yml` are signed; a local
`pnpm release:publish` is unsigned, because `--provenance` needs a CI OIDC
identity that a laptop does not have.

- `release:prepare` requires a `## <version>` section in `CHANGELOG.md`; it
  refuses to bump without one. You can write that section on `main` and leave
  it uncommitted: `prepare` includes it in the release commit, so the changelog
  and the bump pass `verify` in the same PR.
- `release:publish` refuses if the version is already on npm, the tag points
  elsewhere, or the GitHub release exists; use `--resume` / `--update-release`
  to recover. `--resume` also requires `--expect-head <sha>` — the `staged
  commit` printed by the publish run — so the tag can never name a later commit
  than the published tarball. If `main` moved during approval, do not pull;
  rerun from the staged commit.
- `--dry-run` prints the actions without changing anything. `--yes` skips the
  confirmations. `--skip-checks` and `--skip-deploy-check` are escape hatches
  for a broken runner, not the normal path.
- `release:prepare` waits for the deploy run; if GitHub misses the push event,
  it dispatches `deploy.yml` from `main` instead of silently skipping the
  deploy check. It also waits briefly for the release PR's checks to register
  before watching them.
- `release:signed` waits for npm approval; the staged version is not
  installable until you approve it with 2FA. If the wait times out, approve it
  and run `pnpm release:publish --resume --expect-head <staged commit>`.
- For a 2FA account, prefix the local publish with `NPM_OTP=123456`; add
  `--tag next` for an RC (`NPM_OTP=123456 pnpm release:publish --tag next --yes`).

The repo’s `main` ruleset requires a PR and the `verify` check, so
`release:prepare` merges only after CI passes.

## Consuming the built package

`dist/` is ESM-only output. Relative imports in the declarations include the
`.js` extension, so `"moduleResolution": "bundler"` and NodeNext consumers both
resolve them. CommonJS `require` is unsupported, and
`attw --profile esm-only` checks the packed entry points, so a CJS leak fails
the release gate rather than a consumer's build.

All seven entry points are verified against the packed tarball by `publint` and
`attw`, and a release smoke test installs the package into an empty project and
imports the root entry. The install smoke does not import each subpath; the
subpath exports are checked statically against the tarball.

## Limits

- One file per transfer. No resume across a reload — a human restarts it.
- No history, no chat, no two-way stream.
- **Three budgets, not one.** Raw input may be up to **8 MiB**
  (`MAX_INPUT_BYTES`), the compressed body before encryption up to **1 MiB**
  (`MAX_WIRE_BYTES`), and the decoded result up to **8 MiB**
  (`MAX_DECODED_BYTES`). Compression runs first, so a large JSON document can
  fit the wire cap even when its raw size is several times larger.
- **The writer reports the split.** `writer.plainBytes` is the original input,
  `writer.wireBytes` the compressed body (`meta.wireLen`), and
  `writer.payloadBytes` the full assembled payload including metadata and, when
  encrypted, the GCM tag.
- **Limits only tighten.** `limits.maxWireBytes` and `limits.maxInputBytes` on
  the writer, `limits.maxWireBytes` / `limits.maxDecodedBytes` on the reader,
  and the standalone `gunzip` helper's `maxBytes` argument may lower a default
  but never raise it. A limit that is not a positive integer at or below the
  hard ceiling is rejected with `INVALID_ARGUMENT`.
- **0.2 interop:** a no-text 1.0 stream is wire 1 and keeps the encryption
  format, so a 0.2 receiver reads it for plaintext up to 1 MiB, encrypted or
  not — 0.2 still enforces its 1 MiB plaintext cap on encrypted input. A stream
  with `frameText` is wire 2 and needs a 1.0 rc.4+ receiver. For a mixed-version
  fleet, leave `frameText` empty and opt down with
  `limits: { maxInputBytes: 1024 * 1024 }` on the sender.
- **Frame text is normalized.** Controls, bidi controls, invisible format
  characters, and line/paragraph separators become spaces; whitespace collapses;
  leading and trailing spaces are trimmed; the result is truncated to 100 UTF-8
  bytes. Trailing spaces and newlines do not survive, so use a visible separator
  (`•`, `·`, `-`) instead. The label is public and unauthenticated.
- **1 MiB on the wire is minutes, not seconds.** At the `fast` preset an
  incompressible megabyte is K = 1252 blocks, roughly 146 seconds of scanning at
  1.75x overhead. A 100-byte frame text raises K to 1424, about 14% longer. JSON
  compresses 3-8x, so a typical 1 MiB document finishes in 15-30 seconds. The
  sender shows the estimate once the file is loaded.
- Encryption protects against a bystander recording the screen. It does not
  protect against a weak passphrase: a spoken three-word phrase is crackable
  offline in about a day. Six words or a random passphrase.

See [Limits and version compatibility](docs/integration.md#5-limits-and-version-compatibility)
for the constants, the writer fields, and the 0.2 opt-down recipe.

## Documentation

- [API reference](https://orozcoh.github.io/qr-stream/) — TypeDoc for all seven
  public entry points.
- [Examples](examples/) — minimal sender, minimal receiver, and React hooks;
  build with `pnpm examples:build`.
- [Integration guide](docs/integration.md) — hosts, PWA, camera lifecycle,
  limits, errors, styling/i18n, and two-device testing.
- [Migration from 0.2 to 1.0](docs/migration-0.2-to-1.0.md) — API changes with
  before/after code.
- [Troubleshooting](docs/troubleshooting.md) — offline WASM, camera, limits,
  passphrases, CSP, React, and canvas sizing.
- [Threat model](docs/threat-model.md) — malicious payloads, gzip bombs, KDF
  DoS, filename injection, WASM supply chain, and camera privacy.
- [Performance](docs/performance.md) — benchmark numbers, budgets, and method.
- [Wire format](docs/wire-format.md) — packet, metadata, fountain, and crypto.

## Security and community

- [Security policy](SECURITY.md) — supported versions, private vulnerability
  reporting, the threat-model summary, and the no-telemetry, WASM/CDN, and
  camera-privacy guidance.
- [Contributing](CONTRIBUTING.md) — setup, layer rules, public-API and API
  report discipline, the test expectations, and commit style.
- [Support](SUPPORT.md) — where to ask a question, where to report a bug, and
  what to expect (best-effort, no SLA).
- [Release guide](docs/release.md) — preflight, changelog, the full gate,
  publish, provenance, demo deploy, and rollback.
- [Code of conduct](CODE_OF_CONDUCT.md) — Contributor Covenant 2.1.

Please do not open a public issue for a suspected vulnerability: use
[GitHub private vulnerability reporting](https://github.com/orozcoh/qr-stream/security/advisories/new).
