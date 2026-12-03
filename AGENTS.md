# qr-stream — agent guide

`@orozcoh/qr-stream` moves a file between two devices with **no network, pairing,
NFC, or Bluetooth**: one screen animates fountain-coded QR frames, the other
device's camera reads them. This file is the short integration guide for coding
agents. The full portable skill is in [`skills/qr-stream/SKILL.md`](skills/qr-stream/SKILL.md).

## Install

```bash
npm install @orozcoh/qr-stream
# only if this project receives:
npm install zxing-wasm
# only if this project exports GIFs:
npm install gifenc
```

React is an optional peer (`>=18`). The core, `/qr`, and `/gif-export` entries
have no DOM and run in Node 22.13+, a browser, or a worker. The `/gif` decoder is
browser main-thread only; `/browser` and `/react` need a DOM.

## Choose an entry point

| Import | Use it for |
| --- | --- |
| `@orozcoh/qr-stream` | Writer, reader, gzip helpers, errors, limits, and types (DOM-free). |
| `@orozcoh/qr-stream/browser` | `renderQrStream`, `readQrStream`, camera controller. |
| `@orozcoh/qr-stream/qr` | `packetToMatrix`, `matrixToRGBA`, `matrixToArtRGBA`, `createQrStreamFrames`. |
| `@orozcoh/qr-stream/gif` | `createGifArt` (animated GIF module colours). |
| `@orozcoh/qr-stream/gif-export` | `encodeGif`, `encodeQrStreamGif` (GIF bytes, optional `gifenc` peer). |
| `@orozcoh/qr-stream/react` | `QrStreamSender`, `QrStreamReceiver`, hooks, strings. |
| `@orozcoh/qr-stream/browser/zxing` | `createZXingDecoder` (optional peer). |

## Minimal React app

```tsx
import { QrStreamSender, QrStreamReceiver } from '@orozcoh/qr-stream/react';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';

const decoder = () => createZXingDecoder({ wasmUrl: '/assets/zxing_reader.wasm' });

<QrStreamSender accept=".json" frameText="QR Stream transfer — open the app" />
<QrStreamReceiver decoder={decoder} onComplete={(data, filename) => save(data, filename)} />
```

`frameText` is the optional public label a scanner that renders raw bytes shows
before the binary. Empty or omitted keeps the wire 1 layout; a non-empty value
selects wire 2 and requires a rc.4+ receiver. It is normalized: controls and line
separators become spaces, whitespace collapses, and leading/trailing spaces are
trimmed. Trailing spaces and newlines do not survive; use a visible separator.

`useQrStreamReader()` returns `streamInfo` after the first frame:
`{ wireVersion, encrypted, frameText }`. The packaged receiver shows the public
label and an “Encrypted” badge before completion.

For a dialog that stays mounted, pass `active={open}` to the sender and
`enabled={open}` to the receiver. Closing stops the stream and camera but keeps
the form and reader state.

Copy `zxing_reader.wasm` from `node_modules/zxing-wasm/reader/` into `public/`, or
import it with your bundler's `?url` support. The decoder is not shipped by this
package, so a sender-only app installs neither `zxing-wasm` nor a decoder.

The packaged components are self-contained and styleable with `--qrs-*` CSS
variables and zero-specificity `:where()` rules. They are meant to be dropped
into **your** modal; the library does not own dialogs.

## GIF module art

```tsx
<QrStreamSender art />

<QrStreamSender art={{ gif: '/stamp.gif' }} />

// Custom modal / custom controls:
const [settings, setSettings] = useState({
  clamp: 0.6,
  duotone: true,
  keepFunctionPatternsBlack: true,
});
<QrStreamSender
  art={{ gif: '/stamp.gif', controls: false, settings, onSettingsChange: setSettings }}
/>
```

- Smooth playback only; squares only; no frame hold.
- `settings.clamp` is 0-1; the UI supports 0.1-0.7. Above ~0.4 is marked risky
  because contrast drops and a camera can miss frames.
- `duotone` colours light modules too; `keepFunctionPatternsBlack` anchors the
  finder/timing patterns (default true).
- The GIF stays on the sender. A URL must be CORS-reachable; a `Blob`/`File`
  needs no network. A user-uploaded picker (`art` without `gif`) is the primary
  path; the source is capped at 20 MiB by default.
- Animated where `ImageDecoder` exists (Chrome/Edge 94+, Firefox 133+ desktop,
  Safari/iOS 27.3+). Elsewhere the first frame is decoded with
  `createImageBitmap` and shown as static art. With neither, the sender reports
  the error and can still send the plain code.
- Frames are capped at 240 or 32 MB at module resolution; `GifArt` reports
  `animated`, `truncated`, and per-frame `frameDurationsMs` so the UI can explain
  and serialize the result. Art decoding is main-thread only; `gifArtSupport()`
  returns `none` in a worker. On mobile, lower `maxFrames` and `maxSourceBytes`.

For a fully custom sender, compose the low-level pieces:

```ts
const writer = await createQrStreamWriter(bytes, { filename: 'a.json', preset: 'fast' });
const art = await createGifArt(gifSource, { size: writer.version * 4 + 17 });
const controller = renderQrStream({ writer, canvas, art });
controller.setArtOptions({ maxDarkLuma: 0.6 });
```

To export a GIF instead of painting a canvas, install the optional `gifenc`
peer and call the headless encoder. The encoder is DOM-free and worker-safe, but
synchronous; run a large export in a worker:

```ts
import { encodeQrStreamGif } from '@orozcoh/qr-stream/gif-export';

const result = await encodeQrStreamGif({
  writer,
  frames: Math.ceil(writer.k * 1.25), // 1.75 for one-pass reliability
  fps: 10,
  scale: 4,
});
const blob = new Blob([result.bytes], { type: 'image/gif' });
```

The demo uses the sender's imperative `createExportSnapshot()` handle to export
the current writer, art, and mapping settings; see `demo/GifExport.tsx`. Its
single action exports a full-transfer GIF (`K + 25%` frames at 10 fps). The
demo starts at 60% dark clamp with duotone enabled, hides the idle stage until
**Start stream**, and uses custom file pickers with a red X / green tick and a
small filename underneath.

## Receiver password

The receiver always renders the password field with a `Passphrase (optional)`
placeholder. The visible title is gone; the label is visually hidden so screen
readers still name the field. `useQrStreamReader` exposes `needsPassphrase`; an
encrypted transfer shows “Enter file password”, and a wrong attempt adds
`wrongKey` without hiding the field. Call `retryKey(nextPassphrase)` to try
again.

## Pitfalls

- **Camera needs a secure context.** Load over HTTPS or `localhost` once before
  going offline. Receiving needs permissions.
- **Precache the WASM for offline use.** A `.wasm` from `node_modules` is not
  cached by default; add `**/*.wasm` to the PWA glob patterns and verify the
  built `sw.js`.
- **The demo targets JSON; the codec is byte-agnostic.** Default budgets are
  1 MiB compressed wire and 8 MiB raw input; the decoded cap is 8 MiB. A
  `0.2.0` receiver still caps plaintext at 1 MiB.
- **No back channel.** The sender loops forever; the human stops it. Failing to
  finish means keep pointing, not error.
- **One file per transfer.** No resume, history, chat, or two-way stream.
- **`BarcodeDetector` cannot carry this stream.** Packets are binary; use
  `zxing-wasm` (or a decoder with raw bytes).
- **Version compatibility.** `1.0.0-rc.6` reads wire 1 and wire 2. Wire 1 (no
  `frameText`) is shared with rc.5, rc.4, rc.3, rc.2, rc.1, and `0.2.0`; wire 2
  requires rc.4 or newer. `0.1.x` encrypted streams are incompatible. Update
  both devices.

## Errors

Every failure is a `QrStreamError` with stable `code` and `recovery`:

```ts
import { isQrStreamError } from '@orozcoh/qr-stream';
if (isQrStreamError(cause)) report(cause.code, cause.recovery);
```

`WrongKeyError` means retype the passphrase; the ciphertext is kept, so no
rescan. Camera, decoder, GIF, and payload errors carry their own codes.

## Working on this library

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm demo:build

# HTTPS preview on a phone over Tailscale (Tailscale + HTTPS certs required)
pnpm preview:tailscale --build
```

Keep `src/core` DOM-free and run `pnpm api:check` after public API changes. A
wire-format change requires a version bump, a design doc, and a frozen fixture;
read `docs/wire-format.md` before touching the packet layout. Read
[README.md](README.md), [docs/integration.md](docs/integration.md), and
[examples/](examples/) for the full surface.
