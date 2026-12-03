---
name: qr-stream
description: Build offline one-way file transfer between two devices with animated QR codes using @orozcoh/qr-stream. Use for React senders/receivers, camera scanning, offline PWA setup, the optional zxing-wasm decoder, GIF module art, GIF export, and optional readable frame labels.
license: MIT
---

# qr-stream

Use this skill when an app must move a file between two nearby devices with no
network, pairing, NFC, or Bluetooth: one screen animates fountain-coded QR
frames, the other camera reads them. The sender loops until a human stops it;
there is no back channel.

## Decide the layer

| Need | Use |
| --- | --- |
| Quick embed, default look | `QrStreamSender` / `QrStreamReceiver` from `/react` |
| Custom layout or controls | hooks (`useQrStreamWriter`, `useQrStreamReader`, `useCameraReader`) or low-level entries |
| Canvas only | `createQrStreamWriter`, `renderQrStream` |
| Animated GIF module colours | `art` prop or `createGifArt` from `/gif` |
| Download a `.gif` | `encodeQrStreamGif` from `/gif-export` (optional `gifenc` peer) |

Check the actual package version and `README.md` first; this guide targets the
1.0 line. The core, `/qr`, and `/gif-export` entries run in Node 22.13+, a
browser, or a worker. `/gif` is browser main-thread only; `/browser` and
`/react` need a DOM.

## Minimal receiver

The package ships no decoder. Install the optional peer and give it a real URL:

```tsx
import { QrStreamReceiver } from '@orozcoh/qr-stream/react';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';

const decoder = () => createZXingDecoder({ wasmUrl: '/assets/zxing_reader.wasm' });

<QrStreamReceiver
  decoder={decoder}
  onComplete={(data, filename) => save(data, filename)}
/>
```

Copy `zxing_reader.wasm` from `node_modules/zxing-wasm/reader/` into the host's
public assets, or import it with the bundler's `?url` support. For an offline PWA,
precache it and verify the built service worker contains it.

## Minimal sender

```tsx
import { QrStreamSender } from '@orozcoh/qr-stream/react';

<QrStreamSender accept=".json" frameText="QR Stream transfer — open the app" />
```

`frameText` is an optional public label at the start of every frame. Scanners
that render raw bytes show the prose before the binary. It is limited to 100
UTF-8 bytes, costs payload (about 14% more frames at `fast`), and is not
encrypted or authenticated. Empty or omitted keeps the wire 1 layout. Controls
and line separators become spaces; whitespace collapses; leading/trailing spaces
are trimmed. Trailing spaces and newlines do not survive, so use a visible
separator.

`useQrStreamReader()` exposes `streamInfo` after the first frame:
`{ wireVersion, encrypted, frameText }`. The packaged receiver shows the label
and an “Encrypted” badge before completion.

The demo targets JSON; the codec is byte-agnostic. The UI pre-checks the raw
cap; the writer enforces the wire cap. The receiver completes when the fountain
decodes, not when the last frame is shown.

## Custom modal and custom controls

The library does not own dialogs. Wrap the component in the host's modal and
theme it with `--qrs-*` variables. For custom art controls, make `art` controlled:

```tsx
const [settings, setSettings] = useState({
  clamp: 0.6,
  duotone: true,
  keepFunctionPatternsBlack: true,
});

<QrStreamSender
  art={{
    gif: '/stamp.gif',
    controls: false,
    settings,
    onSettingsChange: setSettings,
  }}
/>
```

- `settings.clamp` is 0-1; the built-in UI supports 0.1-0.7 and marks >0.4 risky.
- `settings` makes the mapping controlled; render your own slider/checkboxes.
- If a dev needs to replace the entire sender UI, use the hooks + low-level
  renderer; do not fork the component.
- If the dialog stays mounted, pass `active={open}` to the sender and
  `enabled={open}` to the receiver. Closing stops the stream and camera but keeps
  the form and reader state.

## GIF art

```tsx
<QrStreamSender art />                                  // picker + controls
<QrStreamSender art={{ gif: '/stamp.gif' }} />          // default GIF
<QrStreamSender art={{ gif, controls: false, settings, onSettingsChange }} />
```

Smooth playback only, squares only, no frame hold. The GIF never leaves the
sender. A URL needs CORS; a `Blob`/`File` is local; a user-uploaded picker (`art`
without `gif`) is the primary path. Sources are capped at 20 MiB by default.

Animated art needs `ImageDecoder` (Chrome/Edge 94+, Firefox 133+ desktop,
Safari/iOS 27.3+). Without it, the first frame is decoded with
`createImageBitmap` and shown as static art. Without either, the sender reports
the error and can still send the plain code. Frames are capped at 240 or 32 MB;
`GifArt.animated`, `.truncated`, and `.frameDurationsMs` describe the result.
Art decoding is main-thread only; `gifArtSupport()` returns `none` in a worker.
On mobile, lower `maxFrames` and `maxSourceBytes`.

Low-level:

```ts
const art = await createGifArt(gifSource, { size: writer.version * 4 + 17 });
const controller = renderQrStream({ writer, canvas, art });
controller.setArtOptions({ maxDarkLuma: 0.6, duotone: true });
```

## GIF export

Install the optional `gifenc` peer, then encode the same packets to GIF bytes.
The encoder is DOM-free and worker-safe but synchronous; run a large export in a
worker:

```ts
import { encodeQrStreamGif } from '@orozcoh/qr-stream/gif-export';

const preview = await encodeQrStreamGif({
  writer,
  art,
  artOptions: { maxDarkLuma: 0.4, duotone: true },
  durationSeconds: 8,
  fps: 10,
  scale: 4,
});
const blob = new Blob([preview.bytes], { type: 'image/gif' });
```

`alignArtLoop` defaults to true and extends the frame count to the next whole art
period. For a transfer, use `frames: Math.ceil(writer.k * 1.25)` for a looping
GIF or `1.75 × K` for a one-pass viewer. Plain black/white frames are the most
reliable; art is quantized to 256 colours. `maxBytes` and `maxFrames` guard the
output. The GIF is a recording: encrypt sensitive transfers first, and show it
at 100% / actual size.

For a custom encoder, `createQrStreamFrames` from `/qr` yields finite, timed RGBA
frames; `encodeGif` accepts any frame iterable.

## Offline checklist

1. Serve over HTTPS (or localhost) once so `getUserMedia` is allowed.
2. Install the PWA and confirm the app shell is cached.
3. Precache `zxing_reader.wasm`; include `**/*.wasm` in the Workbox globs.
4. If the GIF is a URL, precache it too; a user-picked GIF is already local.
5. Test with the network actually off, not throttled.

## Pitfalls

- **No back channel.** The receiver cannot tell the sender anything; keep
  pointing until it finishes. Failure to finish is not an error state.
- **`BarcodeDetector` cannot carry the stream.** Packets are binary; its output
  is text. Use a raw-bytes decoder such as `zxing-wasm`.
- **Secure context is mandatory for the camera.** HTTPS or localhost.
- **Caps.** 1 MiB compressed wire, 8 MiB raw input, 8 MiB decoded. Older `0.2.0`
  receivers still cap encrypted plaintext at 1 MiB.
- **Version compatibility.** `1.0.0-rc.6` reads wire 1 and wire 2. Wire 1 (no
  `frameText`) interoperates with rc.5, rc.4, rc.3, rc.2, rc.1, and `0.2.0`;
  wire 2 needs rc.4 or newer. `0.1.x` encrypted streams are incompatible. Update
  both devices.
- **One file per transfer.** No resume across reload, history, chat, or two-way.
- **GIF clamp.** High clamp and duotone look better but reduce contrast; the
  camera is the final judge.

## Errors

Every branchable failure is a `QrStreamError` with a stable `code` and
`recovery`. Branch on those, never on the English message.

```ts
import { isQrStreamError } from '@orozcoh/qr-stream';
if (isQrStreamError(cause)) report(cause.code, cause.recovery);
```

`WrongKeyError` is a retry, not a rescan: the ciphertext is kept. Camera, decoder,
GIF, and payload failures have their own codes (`CAMERA_*`, `DECODER_FAILED`,
`ART_*`, `INPUT_TOO_LARGE`, `WIRE_TOO_LARGE`, ...).

## Do not

- Change the wire format or packet layout without a version bump, a design doc,
  and a frozen fixture.
- Add a decoder dependency to `/browser` without keeping it optional.
- Assume a receiver can acknowledge frames.
- Rely on camera or `ImageDecoder` support in Node or CI; use the loopback
  decoder tests and a real browser for those paths.

## Read more

`README.md`, `docs/integration.md`, `examples/`, and `AGENTS.md` in the package
root. Keep this skill aligned with those files.
