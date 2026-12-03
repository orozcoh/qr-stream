# Host, PWA, and headless integration

This guide is for the host application: the thing that renders a sender, opens a
camera, precaches an offline app, or drives the codec without React. It assumes
the package is installed:

```bash
npm install @orozcoh/qr-stream
```

The core is DOM-free and runs in Node 22.13+. The browser and React entries
need a DOM; the decoder needs `zxing-wasm`, installed separately.

Related: [API reference](https://orozcoh.github.io/qr-stream/),
[migration from 0.2](migration-0.2-to-1.0.md),
[troubleshooting](troubleshooting.md), [threat model](threat-model.md),
[performance](performance.md), and [examples](../examples/).

## 1. Choose an entry point

| Import | What it gives you | Runtime |
|---|---|---|
| `@orozcoh/qr-stream` | Writer, reader, gzip helpers, errors, limits, and types. | Node 22.13+, browser, worker |
| `@orozcoh/qr-stream/browser` | `renderQrStream`, `readQrStream`, camera controller. | Browser main thread (DOM, canvas, camera) |
| `@orozcoh/qr-stream/qr` | `packetToMatrix`, `qrCapacity`, `matrixToRGBA`, `matrixToArtRGBA`. | Node, browser, worker; no DOM |
| `@orozcoh/qr-stream/gif` | `createGifArt`, the `ImageDecoder`-based GIF module source. | Browser main thread; needs `document` |
| `@orozcoh/qr-stream/gif-export` | `encodeGif`, `encodeQrStreamGif`; returns GIF bytes. | Node, browser, worker; no DOM |
| `@orozcoh/qr-stream/react` | `QrStreamSender`, `QrStreamReceiver`, hooks, `ErrorText`, strings. | Browser main thread (React; SSR render only) |
| `@orozcoh/qr-stream/browser/zxing` | `createZXingDecoder`. | Browser (camera path; WASM) |

`/gif-export` is worker-safe but synchronous; run a large export in a worker.
`/gif` is main-thread only in this release: `gifArtSupport()` returns `none` when
there is no `document`.

A minimal headless sender and receiver:

```ts
import { createQrStreamWriter, createQrStreamReader } from '@orozcoh/qr-stream';
import { renderQrStream, readQrStream } from '@orozcoh/qr-stream/browser';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';
```

Use the **hooks** when you want your own layout, copy, or controls. Use the
**packaged components** for a quick embed: they paint their own background,
centre themselves, inject their styles once, and carry no page-level
assumptions. Neither is a wrapper around the other; both sit on the same core.

## 2. Sender

`createQrStreamWriter` prepares the payload. `renderQrStream` animates it.

```ts
import { createQrStreamWriter } from '@orozcoh/qr-stream';
import { renderQrStream } from '@orozcoh/qr-stream/browser';

const writer = await createQrStreamWriter(bytes, {
  filename: 'report.json',
  preset: 'balanced', // 'fast' | 'balanced' | 'dense' | 'extreme'
  // passphrase: 'spoken aloud', // omit for a clear transfer
  // frameText: 'QR Stream transfer — open the QR Stream app', // optional, wire 2
});

const canvas = document.querySelector('canvas')!;
const controller = renderQrStream({
  writer,
  canvas,
  fps: 12, // optional; defaults to the preset's rate
});

controller.play();

// Later, when the human stops the transfer:
controller.stop();
```

### The writer owns the QR version

`writer.version` is the QR version encoded into every packet, and `writer.preset`
is the preset that produced it. Pass the writer, not a separately chosen version:

```ts
renderQrStream({ writer, canvas });
```

Renderer mode requires either `{ writer }` or `{ packets, version }`, never both.
Writer mode reads `writer.version` and defaults `fps` to `writer.preset`'s rate,
so the two cannot disagree. **Never hardcode a preset version** — the table is an
implementation detail, and a hardcoded version paired with a writer's packets
produces frames the receiver cannot read.

For a packet source you generate yourself, the low-level form still exists:

```ts
renderQrStream({ packets: myPackets, version: 25, fps: 10, canvas });
```

### Optional public frame text

`frameText` puts a readable label at the start of every frame. Scanners that
render raw bytes show the prose before the binary:

```ts
const writer = await createQrStreamWriter(bytes, {
  filename: 'report.json',
  preset: 'balanced',
  frameText: 'QR Stream transfer — open the QR Stream app to receive',
});

writer.frameText; // normalized, at most 100 UTF-8 bytes
writer.wireVersion; // 2
```

- Empty or omitted keeps the wire 1 layout byte-for-byte, and older receivers
  still read it.
- 1–100 UTF-8 bytes. Every byte comes out of the payload, not the QR density:
  at `fast`, a 100-byte label costs about 14% more frames.
- The text is public and unauthenticated. It is outside the passphrase and is
  not covered by AES-GCM or the payload SHA-256. Never put a secret in it.
- Controls, bidi controls, invisible format characters, and line separators are
  replaced with spaces; whitespace is collapsed; leading and trailing spaces are
  trimmed; the result is truncated on a code-point boundary. Trailing spaces and
  newlines do not survive, so use a visible separator (`•`, `·`, `-`) instead.
  ASCII is the safest choice.
- The packaged sender renders an input for it; a host can also set the prop:

```tsx
<QrStreamSender frameText="QR Stream transfer — open the QR Stream app" />
```

For a modal that stays mounted, pass `active={isOpen}`. Closing the modal stops
the stream and keeps the selected file and settings; starting again is a click.

### Fixed-size stage

The canvas is sized to an **integer** module scale on every frame. Fractional
scaling is what produces the moire that makes dense codes unreadable, so the
renderer measures the parent element and snaps **down** to a whole multiple of
the module grid. Give the canvas a parent that does not resize while streaming:

```html
<div class="stage" style="width: min(70vw, 420px); aspect-ratio: 1">
  <canvas></canvas>
</div>
```

`size` overrides the parent measurement with a target CSS width in pixels:

```ts
renderQrStream({ writer, canvas, size: 420 });
```

It still snaps down to an integer module scale, so the painted result may be
slightly smaller than `size`. There is a floor: below one CSS pixel per module
the canvas cannot shrink further, so a very small `size` renders at one device
pixel per module and may come out larger than requested.

### `stop()` clears the last frame

`RenderController.stop()` cancels the animation, releases the packet iterator,
and **clears the canvas**. A stopped controller must not leave a scannable frame
on screen — with `k === 1`, the last frame carries the whole file. `pause()` is
different: it freezes the current frame for inspection. Call `stop()` on
unmount, and when the host switches files, density, or passphrase.

## Exporting a GIF

GIF export is a presentation feature: it writes the same packets and QR frames
as the live sender. The wire format and receiver are unchanged. It lives in
`@orozcoh/qr-stream/gif-export`, which is DOM-free and runs in Node, a worker, or
a browser. Encoding is synchronous CPU work; a large export should run in a
worker. Install the optional encoder peer first:

```bash
npm install gifenc
```

### Preview loop with art

`createGifArt` is the browser art decoder. `encodeQrStreamGif` is the
convenience encoder; `durationSeconds` is a minimum when art-loop alignment is on.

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
  // maxFrames: 120,             // default 240
  // maxSourceBytes: 5 * 1024 * 1024, // default 20 MiB
});
art.frameDurationsMs; // per-frame timing, useful for serialization/replay

const preview = await encodeQrStreamGif({
  writer,
  art,
  artOptions: { maxDarkLuma: 0.4, duotone: true },
  durationSeconds: 8,
  fps: 10,
  scale: 4,
});
```

The exporter defaults `alignArtLoop` to `true`. It extends the frame count to the
next whole art period, so the GIF loops without an art discontinuity. The result
reports the effective `frameCount`, `durationMs`, `artLoops`, and
`alignedToArt`. Set `alignArtLoop: false` for an exact duration and a hard cut.

`createGifArt` is main-thread only in this release: it needs `document` for the
canvas and `gifArtSupport()` returns `none` in a worker. The encoder itself is
worker-safe, so a worker export without art is fully supported. Worker-side art
decoding is a post-1.0 `OffscreenCanvas` change; do not assume the current
decoder works off the main thread.

### Transfer loop

For a looping transfer, include the source symbols plus a repair margin. Use
`1.25 × K` for a looping GIF, or `1.75 × K` when the viewer may play it once:

```ts
const transfer = await encodeQrStreamGif({
  writer,
  frames: Math.ceil(writer.k * 1.25),
  fps: 10,
  scale: 4,
});
```

Plain frames use a fixed two-colour palette and are the most reliable. Art is
quantized to 256 colours and should be treated as a preview or a lower-margin
transfer. `maxBytes` defaults to 64 MiB and `maxFrames` to 10,000; both reject
before returning an oversized result.

### Download the bytes

`encodeQrStreamGif` returns a `GifResult`; the host owns the download:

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
the modules. A GIF is a **recording**: if the transfer is unencrypted, anyone
with the file can recover the payload. Encrypt sensitive transfers first.

For a non-GIF encoder, `createQrStreamFrames` from `/qr` yields finite, timed
RGBA frames for APNG, video, or a custom pipeline; `encodeGif` accepts any frame
iterable.

## 3. Receiver and camera lifecycle

The camera path is two pieces: a decoder factory you own, and a controller that
reads frames.

```tsx
import { useCameraReader } from '@orozcoh/qr-stream/react';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';

// Define this once, at module scope or in a useCallback.
const createDecoder = () => createZXingDecoder({ wasmUrl: '/assets/zxing_reader.wasm' });

function Scanner() {
  const { videoRef, start, stop, error } = useCameraReader({
    createDecoder,
    enabled: true,
  });

  if (error?.recovery === 'grant-permission') return <p>Allow camera access.</p>;

  return (
    <>
      <video ref={videoRef} autoPlay playsInline muted />
      <button type="button" onClick={() => void start()}>Start</button>
      <button type="button" onClick={stop}>Stop</button>
    </>
  );
}
```

`createDecoder` is a factory because the hook calls it every time it opens the
camera — a modal closes and reopens, the device switches, or the host calls
`start()` again. Keep the factory's identity stable anyway: the hook reads it
through a ref, so a new function does not restart a live camera, but defining it
once keeps the call site predictable.

### `enabled`, `start()`, and `stop()`

- `enabled` defaults to `true`: the camera opens on mount and closes when it
  turns `false`.
- `enabled: false` is for a preview that should not open until the user asks.
  Manual `start()` still works while `enabled` is false — the host is driving
  the lifecycle.
- `start()` opens the camera if it is not already starting or open. It is safe
  to call repeatedly.
- `stop()` releases the camera, disposes the decoder, and keeps the last device
  list so a restart is fast.
- Unmounting the component also stops the camera, including an open that is
  still waiting for the decoder to load.

For a modal that stays mounted, pass `enabled={isOpen}` to
`QrStreamReceiver`. Closing the modal stops the camera and keeps the typed
passphrase and reader state; reopening starts the camera again.

### Early stream info

The first accepted frame already carries the wire version, the encryption flag,
and the optional public label. `useQrStreamReader()` exposes them before the
transfer finishes:

```tsx
const { streamInfo } = useQrStreamReader();

streamInfo?.frameText; // '' on wire 1, otherwise the public label
streamInfo?.encrypted; // true from the first encrypted frame
```

`QrStreamReceiver` shows the label and an “Encrypted” badge automatically. The
label is public and unauthenticated: render it as text, never as an instruction,
and do not auto-open links from it. The encrypted badge does not mean the file is
decryptable yet; the password prompt still waits for completion.

### Typed errors and recovery

`error` is a `QrStreamError | null`, never a string. Branch on `error.code`, and
use `error.recovery` to decide what to offer:

```tsx
function CameraStatus() {
  const { error, start, cycle } = useCameraReader({ createDecoder });

  if (!error) return null;
  switch (error.recovery) {
    case 'grant-permission':
      return <p>Allow camera access, then try again.</p>;
    case 'change-camera':
      return <button type="button" onClick={() => void cycle()}>Try another camera</button>;
    case 'retry':
      return <button type="button" onClick={() => void start()}>Retry</button>;
    case 'retry-passphrase':
      return <p>Check the passphrase — no need to rescan.</p>;
    default:
      return <p>{error.message}</p>;
  }
}
```

`isQrStreamError(value)` narrows an unknown caught value to the library's error
type. A failed `start()` records the error on `error`; the hook resolves rather
than rejecting, so `try { await start() } catch` never sees the failure. Handle
the error state, not a rejection.

Torch is deliberately not exposed. The sender is a screen, so a torch adds
glare rather than signal. If a host has a genuine platform-specific need, use
the controller's `applyConstraints(...)` escape hatch and treat it as advanced,
host-owned behavior.

### React 18 and React 19

`videoRef` is a plain `{ current: HTMLVideoElement | null }` object, structurally
assignable to both React 18's `RefObject<HTMLVideoElement>` and React 19's
`RefObject<HTMLVideoElement | null>`. It works without a cast:

```tsx
const { videoRef } = useCameraReader({ createDecoder });
return <video ref={videoRef} autoPlay playsInline muted />;
```

The React entry supports React 18 and 19. The hook uses an object ref (not a
callback ref) and its own generation guard, so the same open/stop lifecycle
works on both versions.

### Headless camera

Without React, `readQrStream` is the same controller:

```ts
import { readQrStream } from '@orozcoh/qr-stream/browser';

const controller = await readQrStream({ video, decode });
controller.onSymbol((bytes) => reader.add(bytes));
controller.onError((error) => show(error.code, error.recovery));
```

`decode` is required. There is deliberately no default decoder: a built-in one
would put roughly 925 KB of WASM into every project that imports
`@orozcoh/qr-stream/browser`.

## 4. Offline PWA checklist

The failure this section prevents is easy to misread. The app loads from cache,
the decoder cannot load the WASM, and `start()` ends with a `DECODER_FAILED`
error **before the camera opens** — not a live preview full of silent frame
failures. Online the decoder fetches the asset and looks fine; in the airgap
every transfer is blocked at the decoder.

### Secure context

`getUserMedia` requires a secure context. Serve the app over **HTTPS** or on
`localhost`/`127.0.0.1`. A plain-HTTP LAN address is not a secure context, even
on the same Wi-Fi.

### Copy `zxing_reader.wasm` into your origin

Import the WASM through your bundler so it is emitted as an asset on your own
origin, then pass that URL as `wasmUrl`:

```ts
import zxingUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';

export const createDecoder = () => createZXingDecoder({ wasmUrl: zxingUrl });
```

`wasmUrl` is **required**. `createZXingDecoder` throws `INVALID_ARGUMENT` with
recovery `none` when it is missing or empty. This library does not use
`zxing-wasm`'s implicit CDN fallback: that fallback works online and fails in the
airgap, which is exactly where the app is supposed to work. If you hardcode a
path instead of using `?url`, make sure your host actually serves the file from
your origin.

### Workbox: precache the WASM

`vite-plugin-pwa` does not include a `.wasm` that came from `node_modules`
unless `globPatterns` says so. The demo uses:

```ts
VitePWA({
  registerType: 'autoUpdate',
  workbox: {
    globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
    maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
  },
});
```

`maximumFileSizeToCacheInBytes` must be at least as large as the largest asset
you precache. The decoder is roughly 925 KB today, so Workbox's 2 MiB default is
enough for it; raise the ceiling if your build or a future decoder grows past
that. The demo uses 8 MiB.

### CSP: allow the WASM runtime

A strict `script-src` blocks WebAssembly compilation. Add `'wasm-unsafe-eval'`
(not the broader `'unsafe-eval'`):

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'
```

The demo's full policy also allows inline styles and `blob:`/`data:` images for
the canvas and download link. Keep `camera=(self)` in `Permissions-Policy` so
the embedded preview is allowed to ask for the camera.

### Verify the built service worker

A successful build is not proof. Search the generated `sw.js` for the decoder
filename:

```bash
grep -o 'zxing_reader[^"]*' demo/dist/sw.js
```

You should see the hashed asset (for example `zxing_reader-abc123.wasm`). If the
search is empty, the glob is wrong and the receiver will fail offline. The demo
pins the glob and CSP in `tests/pwa-config.test.ts`; the built-`sw.js` search is
the runtime proof.

### No CDN fallback

There is no online fallback to hide a missing asset. The decoder either loads
from the `wasmUrl` you passed or the transfer does not work. That is deliberate:
a fallback turns a build error into a field failure.

## 5. Limits and version compatibility

Three budgets, three purposes:

| Constant | Value | What it bounds |
|---|---|---|
| `MAX_WIRE_BYTES` | 1 MiB (1,048,576) | Compressed body **before** encryption. |
| `MAX_INPUT_BYTES` | 8 MiB | Raw input, before compression. |
| `MAX_DECODED_BYTES` | 8 MiB | Decompressed output a reader will materialise. |

The wire budget is the transfer budget. Compression happens first, so raw size
and wire size are independent: an 8 MiB document fits only when it compresses
below 1 MiB (about 8×), while a 2 MiB document fits at 2×. What never fits is
incompressible data above 1 MiB.

The writer reports all three sizes:

```ts
writer.plainBytes; // original input bytes
writer.wireBytes; // compressed body before encryption; equals writer.meta.wireLen
writer.payloadBytes; // varint + metadata + wire body (and the GCM tag when encrypted)
```

### Limits only tighten

`maxWireBytes` and `maxInputBytes` are writer budgets; `maxWireBytes` and
`maxDecodedBytes` are reader budgets. A limit may only **tighten** the library
default. Values that are not positive integers at or below the hard ceiling are
rejected with `INVALID_ARGUMENT` and `details: { name, value, ceiling }`.

```ts
const writer = await createQrStreamWriter(bytes, {
  filename: 'report.json',
  preset: 'balanced',
  limits: { maxWireBytes: 256 * 1024, maxInputBytes: 512 * 1024 },
});
```

Reader limits are initial configuration for one reader instance; they are not a
per-frame setting.

The standalone `gunzip` helper exported from the root entry obeys the same
tighten-only ceiling: its `maxBytes` argument defaults to `MAX_DECODED_BYTES`
and a value that is not a positive integer at or below it is rejected with
`INVALID_ARGUMENT` before any bytes are parsed. A gzip bomb handed straight to
the helper is capped exactly as the reader would cap it.

### 0.2 compatibility

The wire format gained an opt-in version 2 for frame text. A 1.0 build reads
both versions. A 1.0 stream with **no frame text** is wire 1 and is readable by
a 0.2 receiver when the plaintext is **at most 1 MiB**, because the compressed
body is then at most 1 MiB and the decoded result stays under 0.2's cap. A 1.0
sender can accept up to 8 MiB of raw input as long as the compressed wire fits;
a 0.2 receiver rejects a decoded result over 1 MiB.

A stream **with frame text** is wire 2 and is not readable by 0.2 or rc.3
receivers. Leave `frameText` empty for a mixed-version deployment, or update
both devices.

For a mixed-version deployment, opt down to the 0.2 input cap so every transfer
you produce stays readable by the older device:

```ts
const writer = await createQrStreamWriter(bytes, {
  filename: 'report.json',
  preset: 'balanced',
  limits: { maxInputBytes: 1024 * 1024 },
});
```

The React sender takes the same budgets as a prop:

```tsx
<QrStreamSender limits={{ maxInputBytes: 1024 * 1024 }} />
```

The encryption format is unchanged too, but the 1 MiB plaintext cap still
applies to encrypted 0.2 streams: a 0.2 receiver cannot decrypt a 1.0 encrypted
transfer whose plaintext exceeds 1 MiB. Encrypted streams are still not
wire-compatible with `0.1.x` because of the metadata AAD added in `0.2.0`.

## 6. Error handling

Every branchable failure carries a `QrStreamErrorCode` and a
`QrStreamRecovery`. Messages are human-readable and may change; `code` and
`recovery` are the stable API.

| Code | Meaning | Default `recovery` |
|---|---|---|
| `INPUT_TOO_LARGE` | Raw input over `maxInputBytes`. | `change-input` |
| `WIRE_TOO_LARGE` | Compressed body over `maxWireBytes`. | `change-input` |
| `DECODED_TOO_LARGE` | Decompressed result over `maxDecodedBytes`. | `none` |
| `UNSUPPORTED_RUNTIME` | `CompressionStream`, `DecompressionStream`, or Web Crypto is missing. | `upgrade-browser` |
| `INVALID_ARGUMENT` | Bad limit, size, colour, or render mode. | `none` |
| `INVALID_QR_VERSION` | QR version out of range or encoder mismatch. | `none` |
| `INVALID_SCALE` | Raster scale is not a positive integer. | `none` |
| `PACKET_TOO_LARGE` | Packet does not fit the declared QR version. | `none` |
| `INVALID_PACKET` | Reserved for a malformed frame; `reader.add` returns `'invalid'` instead. | `none` |
| `INVALID_METADATA` | Truncated or inconsistent metadata block. | `rescan` |
| `UNSUPPORTED_VERSION` | Metadata version newer than this library. | `upgrade-library` |
| `COMPRESSION_FAILED` | gzip failed. | `retry` |
| `DECOMPRESSION_FAILED` | gunzip failed. | `rescan` |
| `CRYPTO_FAILED` | A Web Crypto operation failed. | `retry` |
| `WRONG_PASSPHRASE` | AES-GCM authentication failed. | `retry-passphrase` |
| `PAYLOAD_CORRUPT` | Length or SHA-256 mismatch after decoding. | `rescan` |
| `CAMERA_PERMISSION_DENIED` | Camera permission was refused. | `grant-permission` |
| `CAMERA_NOT_FOUND` | No camera on this device. | `change-camera` |
| `CAMERA_IN_USE` | Another app holds the camera. | `change-camera` |
| `CAMERA_UNAVAILABLE` | The camera could not be opened. | `change-camera` |
| `CAMERA_CONSTRAINTS_FAILED` | The camera refused the requested constraints. | `change-camera` |
| `DECODER_FAILED` | Decoder construction or frame decoding failed. | `retry` |
| `RENDER_FAILED` | A 2D canvas context was unavailable. | `none` |

The full recovery set is `retry`, `retry-passphrase`, `rescan`, `change-input`,
`change-camera`, `grant-permission`, `upgrade-browser`, `upgrade-library`, and
`none`.

```ts
import { isQrStreamError } from '@orozcoh/qr-stream';

try {
  await something();
} catch (cause) {
  if (isQrStreamError(cause)) {
    report(cause.code, cause.recovery, cause.details);
  } else {
    throw cause;
  }
}
```

`isQrStreamError` is an `instanceof` check. If your build can load two copies of
this package (a duplicated dependency), narrow on the presence of `code` and
`recovery` instead.

### Wrong key: retry without rescanning

`reader.result(passphrase)` throws `WrongKeyError` with code `WRONG_PASSPHRASE`
when AES-GCM authentication fails — a mistyped passphrase, or a damaged
payload. The reader keeps the assembled ciphertext, so a retry costs a retype,
not another scan:

```ts
try {
  const result = await reader.result(passphrase);
  // ...
} catch (cause) {
  if (isQrStreamError(cause) && cause.code === 'WRONG_PASSPHRASE') {
    // Ask for the passphrase again; keep the same reader.
  }
}
```

In React, `useQrStreamReader` exposes `needsPassphrase`, `wrongKey`, and
`retryKey(nextPassphrase)`. Keep the field visible before and after a failed
attempt:

```tsx
import { useState } from 'react';
import { useQrStreamReader } from '@orozcoh/qr-stream/react';

function Unlock({ passphrase }: { passphrase?: string }) {
  const { needsPassphrase, wrongKey, retryKey } = useQrStreamReader({ passphrase });
  const [typed, setTyped] = useState('');

  return (
    <>
      {needsPassphrase || wrongKey ? (
        <p role="alert">
          Enter file password
          {wrongKey ? ' That passphrase does not match. Try again.' : ''}
        </p>
      ) : null}
      <input
        type="password"
        value={typed}
        placeholder="optional"
        onChange={(event) => setTyped(event.target.value)}
      />
      <button type="button" onClick={() => void retryKey(typed)}>Unlock</button>
    </>
  );
}
```

`QrStreamReceiver` renders this flow for you. The packaged copy says "try again
— no need to rescan" so the human does not walk back to the sender.

### `formatError` and `ErrorText`

Hosts translate errors with `formatError`, which receives the typed error and
returns the string to display:

```tsx
<QrStreamReceiver
  decoder={createDecoder}
  formatError={(error) => t(`error.${error.code}`)}
/>
```

`ErrorText` renders the one error surface for the packaged components with
`role="alert"`, so camera, decoder, writer, and reader failures are all
announced the same way. `defaultFormatError` is the default: the error's own
message.

## 7. Styling and i18n

### Styling

The packaged components inject their styles once. Every rule sits inside
`:where()`, so it has **zero specificity**: a host's plain class or tag selector
wins without `!important`. Colours and dimensions are `--qrs-*` custom
properties on `.qrs`:

```css
.qrs {
  --qrs-bg: #0b1120;
  --qrs-surface: #1e293b;
  --qrs-fg: #f8fafc;
  --qrs-muted: #94a3b8;
  --qrs-border: #334155;
  --qrs-accent: #6366f1;
  --qrs-on-accent: #ffffff;
  --qrs-danger: #f87171;
  --qrs-radius: 12px;
  --qrs-width: 360px;
  --qrs-font: ui-sans-serif, system-ui, sans-serif;
}
```

Set a variable on any ancestor; it inherits into the component. Do not fight
the canvas with a CSS width or height — the renderer sizes it to an integer
module scale, and stretching it reintroduces fractional scaling.

For a custom sender, pass `size` and `colors` to the renderer:

```ts
renderQrStream({
  writer,
  canvas,
  size: 420,
  colors: {
    quietZone: 4,
    dark: [15, 23, 42, 255],
    light: [248, 250, 252, 255],
  },
});
```

`size` belongs to `renderQrStream` only. The lower-level
`matrixToRGBA(matrix, scale, options?)` takes an integer **pixels per module**
for `scale`, not a target size, plus the same colour and quiet-zone options:

```ts
import { matrixToRGBA } from '@orozcoh/qr-stream/qr';

const image = matrixToRGBA(matrix, 8, {
  quietZone: 4,
  dark: [15, 23, 42, 255],
  light: [248, 250, 252, 255],
});
```

Colours are `[red, green, blue, alpha]` tuples of integers from 0 to 255. Dark
modules must be darker than light ones; an inverted code is not guaranteed to
decode. The quiet zone is in modules and must be a non-negative integer.
Defaults are opaque black on white, with a 4-module quiet zone.

### Copy and placeholders

Every visible string in `QrStreamSender` and `QrStreamReceiver` comes from
`QrStreamStrings`, so a host translates the whole UI with one prop:

```tsx
<QrStreamSender
  strings={{
    start: 'Iniciar transmisión',
    stop: 'Detener',
    progress: '{solved} / {k} bloques · {percent}% · {rate} fotogramas/s',
  }}
/>
```

Defaults are in `DEFAULT_QR_STREAM_STRINGS`. `strings` is
`Partial<QrStreamStrings>`; an omitted key keeps its default, and `undefined`
does not blank a default out.

Templates use `{placeholder}` placeholders resolved by `formatQrString`. A value
is substituted verbatim — `$&` and `$1` are not treated as replacement
patterns — and an unknown placeholder stays visible, so a missing translation
shows up in the UI instead of silently swallowing the word.

The sender uses `{fps}`, `{estimate}`, `{types}`, `{name}`, `{kb}`, `{limit}`,
and `{version}`. The receiver uses `{solved}`, `{k}`, `{percent}`, `{rate}`,
`{filename}`, `{count}`, `{value}`, `{label}`, `{width}`, `{height}`, `{fps}`,
and `{focus}`. The estimate already carries its `~` prefix; it is a formatted
value, not a label.

`formatError` is the template for errors: it receives the typed error, so a host
can map `error.code` to a translated sentence without matching on English
messages.

## 8. Testing on two devices

Do this with the real devices, over the network path the users will have.

1. **Secure context.** Deploy over HTTPS, or serve on `localhost`. A plain-HTTP
   LAN URL has no camera access.
2. **Plain transfer.** Send a small JSON file. Confirm the receiver reaches
   `{solved} / {k}` complete, verifies the SHA-256, and saves the same bytes.
3. **Encrypted transfer.** Repeat with a passphrase spoken aloud and typed on
   both devices. Then type it wrong on purpose: the receiver must offer the
   unlock flow and recover **without rescanning** (`WRONG_PASSPHRASE`).
4. **More than 1 MiB, compressible.** Send a JSON document over 1 MiB with
   repeated records. It must be accepted (raw input up to 8 MiB) because the
   compressed wire stays under 1 MiB, and it must round-trip byte-for-byte.
5. **The wire boundary, incompressible.** A 1 MiB incompressible file is
   exactly at the wire cap and must be accepted; 1 MiB + 1 byte must be rejected
   with `WIRE_TOO_LARGE` and `recovery: 'change-input'` instead of starting a
   transfer that cannot finish. If the larger file is accepted, the budget is
   not wired through.
6. **Stop and start.** Stop the sender: the last frame must disappear (not
   remain scannable). Stop the receiver: the camera light must go out. Start
   both again and finish a transfer.
7. **Camera zoom.** If the device reports a zoom range, adjust it and confirm
   the preview changes and the code still decodes.
8. **Offline PWA.** Install the app on each device once while online. Then turn
   networking off (airplane mode, not just Wi-Fi), relaunch from the home
   screen, and complete a transfer. This is the only check that proves the
   `zxing_reader.wasm` asset was precached; see
   [Offline PWA checklist](#4-offline-pwa-checklist).

Repeat the plain and encrypted cases on both browsers you intend to support.
Dense presets are the ones most likely to expose a focus or scaling problem, so
run at least one pass at `dense` or `extreme` on the older phone.
