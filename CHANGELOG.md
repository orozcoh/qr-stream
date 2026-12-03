# Changelog

## 1.0.0-rc.7 — 2026-12-03

**Validation candidate.** The wire format is unchanged and no public API moved.
This RC closes the leads from the source-only pre-1.0 security review: camera
teardown no longer delivers a frame that lost the race with `stop()`, and the
signed release path can no longer tag a commit other than the one whose tarball
was staged.

### Camera teardown

- `stop()`, `enabled: false`, and unmount now suppress a decoder result that was
  already in flight. The controller drops the frame instead of calling
  `onSymbol`, ignores a late decode failure, and makes `select`, `rescan`,
  `cycle`, `onSymbol`, and `onError` inert. The decoder is disposed only once
  that decode settles, so `dispose()` never overlaps `decode()`.
- `useCameraReader` applies the same generation check to the controller's
  `onSymbol` and `onError`, so a host-supplied decoder cannot deliver a symbol or
  an error after the hook stopped.
- The receiver example releases a camera that finishes opening after Stop was
  pressed, instead of leaving it live with the Stop control disabled.

### Release pipeline

- The npm dist-tag is validated against npm's tag grammar and refused for any
  control character, and it reaches the stage step as a step output rather than a
  job-wide environment assignment.
- `publish.yml` skips a run that was not dispatched from `main` and prints the
  staged commit for the completion step.
- `release:publish --resume` requires `--expect-head <sha>` and refuses any other
  HEAD, so a tag and a GitHub release cannot name a later commit than the
  published tarball. `release:signed` passes the dispatched run's commit
  automatically, and a bound release no longer dispatches a deploy for a newer
  `main`.

## 1.0.0-rc.6 — 2026-12-02

**Validation candidate.** rc.5 froze the 1.0 API and behavior; this RC exists
so the consuming app and real devices can validate the hardening below before
`1.0.0` ships. It is published under the `next` dist-tag — `latest` stays on
`0.2.0` — and the wire format is unchanged.

### Rollover correctness

- The writer now generates each packet's fountain payload from its transmitted
  (wrapped) `symbolIdx`, so a rollover repeats complete valid packets: the full
  cycle recurs every 65,535 emissions. Previously the header wrapped while the
  payload kept advancing, so the packet sent at rollover claimed an earlier
  index while carrying different symbol data. Existing receivers deduplicate
  the repeats, and a receiver that joins late can start from any repeated
  cycle.

### Decoded-budget enforcement

- The standalone `gunzip(bytes, maxBytes?)` helper now validates its budget
  before parsing, with the same tighten-only ceiling as the reader's
  `maxDecodedBytes`: a value that is not a positive integer at or below
  `MAX_DECODED_BYTES` fails with `INVALID_ARGUMENT` and
  `details: { name, value, ceiling }`. The streaming abort at the cap is
  unchanged.

### Safe prerelease tags

- Every publish path — `pnpm release:publish`, `pnpm release:signed`, and the
  publish workflow — now shares one dist-tag policy: a prerelease infers
  `next`, a stable release infers `latest`, and a prerelease explicitly
  targeting `latest` is refused. A release candidate can no longer move the
  stable channel by accident.

### Complete installed docs

- The npm tarball now ships the consumer guides (`docs/*.md`), the runnable
  examples (`examples/*.html`, `examples/src`, `examples/vite.config.ts`),
  and the support pages (this changelog, `SECURITY.md`, `SUPPORT.md`,
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`). Every relative link in packed
  Markdown is verified against the tarball; generated API docs, internal
  planning notes, and example build output stay out.

### Seven-entry API reference

- The generated TypeDoc reference covers all seven entry points: the root,
  `/browser`, `/qr`, `/react`, `/browser/zxing`, `/gif`, and `/gif-export`.
  The root-entry docs no longer advertise internal packet or crypto helpers,
  and the import guidance states the ESM-only output checked by
  `attw --profile esm-only`.

## 1.0.0-rc.5 — 2026-11-30

**Final release candidate.** This is the 1.0 API and behavior freeze. The wire
format is unchanged; `1.0.0` follows as a version-only release after the soak.

### Early stream info

- `QrStreamReader` gains `streamInfo()`: `{ wireVersion, encrypted, frameText }`
  from the first accepted frame, or `null` before it. `frameText` is `''` on
  wire 1 and the public label on wire 2.
- `useQrStreamReader()` exposes the same value as `streamInfo`; reset clears it.
- `QrStreamReceiver` shows the public label and an **Encrypted** badge before
  the transfer completes. The password prompt still waits for completion.

### GIF art timing

- `GifArt` gains `frameDurationsMs`, one entry per frame. Hosts that serialize
  or replay art no longer need to cast or guess the per-frame timing.
- `gifArtSupport()` now returns `none` when there is no `document`, matching the
  main-thread-only decoder. This fixes a false `animated` answer in workers and
  SSR.

### Docs and release hygiene

- Runtime support is documented per entry point: Node 22.13+, browser, worker,
  or browser main thread.
- The Node floor is now consistent: `engines` is `>=22.13`, and the README,
  AGENTS guide, skill, and release guide say the same.
- GIF encoding is documented as synchronous, worker-safe CPU work; art decoding
  is main-thread only in this release.
- Frame-text normalization is documented, including the fact that trailing
  spaces and newlines are trimmed; use a visible separator.
- `createExportSnapshot()` is documented as a live, main-thread object graph,
  not structured-cloneable data.
- The React entry budget moves from 30 kB to 30.3 kB gzipped for the early
  stream-info banner and badge (CI measures 30.23 kB).

### Explicitly post-1.0

- No `ArtClip`, worker-safe live art, public worker protocol, frame-text padding
  option, or default art-cap change. These remain additive candidates for 1.1+.

## 1.0.0-rc.4 — 2026-11-30

**Release candidate.** Adds optional frame text (wire 2), GIF export, and the
receiver password prompt. Streams without frame text remain wire 1 and keep the
older receiver compatibility promise.

### Frame text (wire 2)

- `createQrStreamWriter` accepts `frameText`; `QrStreamSender` renders a public
  message input and accepts the prop.
- Up to 100 UTF-8 bytes at byte 0, followed by a NUL and the normal packet. The
  frame still fills the QR capacity, so the QR version and density do not
  change; the payload shrinks by the text length plus one byte.
- Empty or omitted → wire 1, byte-for-byte. A no-text stream stays readable by
  rc.3/rc.2/rc.1/`0.2.0` receivers.
- The reader reads wire 1 and wire 2. `MAX_SOURCE_BLOCKS` is recomputed for the
  737-byte worst-case block (1424).
- The text is public and unauthenticated: outside the GCM AAD and the payload
  SHA-256. Hosts must present it as a label, not a trusted instruction.
- The wire layout is documented in `docs/wire-format.md`.
- The core bundle is about 6.3 kB gzipped, 202 B over the old 6 kB limit; the
  size budget moves to 6.5 kB. The `/qr` entry is 65 B over its old 10 kB limit;
  that budget moves to 10.2 kB.

### GIF export

- New `@orozcoh/qr-stream/gif-export` entry: `encodeGif` and
  `encodeQrStreamGif` produce GIF bytes from QR frames; `gifenc` is an optional
  peer.
- `createQrStreamFrames` joins `/qr` to yield finite, timed RGBA frames for GIF,
  APNG, video, or custom encoders.
- Animated art loops align to whole periods by default (`alignArtLoop`), so the
  GIF loops without an art discontinuity.
- Plain frames use a two-colour palette; art quantizes to 256 colours. The wire
  format and receiver are unchanged.
- The demo's Send panel downloads a full-transfer GIF using the sender's current
  art and settings.

### Receiver password prompt

- The receiver keeps the optional password field visible at all times.
- An encrypted transfer shows “Enter file password” in the warning area instead
  of reporting a wrong key before the user has entered one.
- The field and the typed value remain visible through a wrong-key retry.
- `useQrStreamReader` exposes `needsPassphrase` so headless hosts can match the
  packaged receiver's behavior.

### UI copy

- The receiver password field drops its visible title; the placeholder is now
  `Passphrase (optional)`. The label stays visually hidden for screen readers.
- The receiver's redundant **Switch camera** button is removed; the camera
  picker handles switching. The `switchCamera` and `switching` string keys are
  removed, so hosts that override them must drop those overrides.
- The art checkboxes are now simply **Duotone** and **Black tracking patterns**.
- Closing the demo modal no longer resets the sender or receiver form; the
  stream and camera stop while the components stay mounted. The demo's modal no
  longer auto-focuses the passphrase field.
- The sender's **Start stream** button shows “Preparing…” only after a click, not
  while a keystroke rebuilds the writer.
- The receiver camera preview is square (1:1) instead of 4:3, matching the QR.

### Demo polish

- New `pnpm preview:tailscale` starts the built demo and exposes it over HTTPS
  through Tailscale Serve for phone testing.
- The receiver camera picker uses the same 360px control width as the password
  field and primary buttons.
- The payload and GIF art pickers share the first row at 50/50 width.
- Both file pickers use a custom choose button with a red X before selection,
  a green tick after selection, and a small filename underneath.
- The visible “stays on this device” copy is removed from the GIF picker.
- The demo starts at 60% dark clamp with duotone enabled.
- The idle sender stage is hidden until **Start stream**.
- The demo's GIF export controls are centered under the sender.

## 1.0.0-rc.3 — 2026-11-29

**Release candidate.** Adds the continuously moving receiver scan bar and the
signed-publish release tooling. The wire format is unchanged; plaintext streams
interoperate with rc.2, rc.1, and `0.2.0`.

### Receiver progress

- `reader.progress()` now includes `received`, the count of distinct symbols
  accepted (duplicates excluded).
- The receiver bar tracks collection (`received / k`) instead of decoded blocks,
  so it moves continuously during long scans. Solved blocks and the true rate
  stay in the text; the bar caps at 99% until `solved === k` because the fountain
  still needs more than `k` symbols.

### Release tooling

- `pnpm release:signed` reads the version from `package.json`, infers the
  dist-tag (`next` for prereleases, otherwise `latest`), dispatches the
  provenance-signing GitHub Actions workflow, waits for npm 2FA approval, then
  tags, creates the GitHub release, marks RCs pre-release, and smoke-tests.
- `release:prepare` now waits for the release PR's checks to register before
  watching them.

## 1.0.0-rc.2 — 2026-11-28

**Release candidate.** This RC adds the GIF module-art feature and the agent
docs after rc.1; the API freeze moves to rc.2. The wire format is unchanged, so
rc.2 plaintext streams interoperate with rc.1 and `0.2.0` (subject to 0.2's
1 MiB plaintext cap).

### GIF module art

- `QrStreamSender` accepts `art`: a GIF picker plus live dark-clamp, duotone,
  and keep-finder/timing controls. Smooth playback only; packets and the wire
  format are unchanged.
- New `@orozcoh/qr-stream/gif` entry: `createGifArt` decodes a GIF URL or Blob
  with the platform `ImageDecoder` and caches module-resolution frames.
- `renderQrStream` accepts `art` and gets an independent frame clock;
  `setArtOptions` updates the mapping without restarting the stream.
- `matrixToArtRGBA` joins `/qr` as the DOM-free renderer for per-module art.
- `art.settings` + `art.onSettingsChange` make the mapping controlled, so a host
  can render its own controls in a custom modal with `controls: false`.
- Animated art uses `ImageDecoder` where available (Chrome/Edge 94+, Firefox 133+
  desktop, Safari/iOS 27.3+); elsewhere the first frame is decoded with
  `createImageBitmap` and shown as static art. If neither exists, the sender
  reports the error and can still send the plain code.
- User-uploaded GIFs are validated against a 20 MiB source cap, with Remove GIF,
  decode status, and static/truncated notes. Mapping controls stay disabled
  until a GIF is selected.
- New typed errors: `ART_LOAD_FAILED`, `ART_DECODE_FAILED`.
- The package now ships `AGENTS.md` and `skills/qr-stream/SKILL.md` for
  downstream coding agents.

## 1.0.0-rc.1 — 2026-11-16

**Release candidate; no new features after this point.** This is a pre-release:
it **will be published** under the `next` dist-tag; publication is pending and
`latest` still resolves to `0.2.0` until the final `1.0.0` publish. The public
API is frozen as documented in `etc/*.api.md`; only regressions and contract
gaps may change before `1.0.0`.

Field validation (two-device matrix + one-week pilot) is pending; no 1.0.0
final claim.

Tooling: development and CI require Node 22.13+ and pnpm 11 (pnpm 11 itself
requires Node 22.13). The browser bundle is runtime-agnostic and the supported
browser matrix is unchanged.

Torch is deliberately not part of the 1.0 API: the sender is a screen, so a
torch adds glare rather than signal. `applyConstraints` remains for advanced
platform-specific constraints.

### 1.0 feature surface

- React 18 support (`>=18` peer range) with a dedicated React 18 typecheck and
  runtime fixture.
- One typed error surface: stable `QrStreamErrorCode`s and `QrStreamError`
  subclasses (`PayloadTooLargeError`, `WrongKeyError`, `CameraError`,
  `DecoderError`, `RenderError`), each with a `recovery` hint, plus
  `isQrStreamError`.
- `QrStreamWriter` introspection (`version`, `preset`, `plainBytes`,
  `wireBytes`, `payloadBytes`, `encrypted`) and `renderQrStream({ writer })`.
- Wire-based limits: `MAX_WIRE_BYTES` (1 MiB compressed body),
  `MAX_INPUT_BYTES` (8 MiB raw input), `MAX_DECODED_BYTES` (8 MiB decoded), and
  per-call `limits` that may only tighten the defaults.
- Camera lifecycle on `useCameraReader`: `start()`, `stop()`, `enabled`, and
  `starting`, with camera failures surfaced as typed errors.
- Packaged React components with `strings` overrides, a `formatError` prop, and
  accessibility fixes (labelled preview and canvas, `role="alert"` errors,
  progress announcements).
- Colors and explicit `size` for `matrixToRGBA` / `renderQrStream`.
- Guide set: API reference, `docs/integration.md`, `docs/migration-0.2-to-1.0.md`,
  examples, and the demo PWA.

### Hardening (0.4.0 milestone / 0.5.0 internal)

The 0.5.0 milestone was internal only and was never published; its hardening
lands in this RC.

- Property-based fuzz tests for every peer-controlled parser (frame header,
  metadata, varints, gzip budget, fountain parameters).
- Interoperability fixtures for 0.2 streams and cross-version reader/sender
  pairs.
- Browser end-to-end coverage: sender rendering, camera lifecycle, and an
  offline PWA receive.
- Render benchmarks with enforced allocation and time budgets
  (`pnpm bench:check`).
- Committed API report (`etc/*.api.md`) checked in CI, so an API change cannot
  merge silently.
- TypeDoc API reference, buildable docs and examples.
- FOSS infrastructure: `SECURITY.md`, `CONTRIBUTING.md`, release guide, CI
  provenance publish workflow, and the accessibility/i18n checks.

### Compatibility

- The wire format and encryption format are unchanged from 0.2. 0.2 and 1.0
  exchange plaintext up to 1 MiB in both directions, encrypted streams
  included; 0.2 still enforces its 1 MiB plaintext cap on encrypted input. A 0.2
  receiver rejects a 1.0 stream whose plaintext exceeds 1 MiB; set
  `limits: { maxInputBytes: 1024 * 1024 }` on the sender for mixed-version
  deployments. See
  [Limits and version compatibility](docs/integration.md#5-limits-and-version-compatibility).
- The package API changed from 0.2; there are no aliases. The root entry is the
  transfer surface (writer, reader, limits, typed errors); packet, fountain,
  crypto, metadata, varint, PRNG, and CRC-32 helpers are internal and absent
  from `etc/*.api.md`. See
  [Migrating from 0.2 to 1.0](docs/migration-0.2-to-1.0.md).

## 0.3.0 — 2026-11-16

**Never published.** This section is retained as the historical internal
milestone; 0.3.0 never reached npm and `1.0.0-rc.1` supersedes it.

### Added

- React 18 support: the peer range is now `>=18`, with a React 18 typecheck
  fixture (`pnpm typecheck:react18`).
- `QrStreamWriter` describes the stream without decoding it: `version`,
  `preset`, `plainBytes`, `wireBytes`, `payloadBytes`, and `encrypted`.
- `renderQrStream({ writer })` renders directly from a writer; raw packets plus
  an explicit version remain supported.
- Wire-based limits: `MAX_WIRE_BYTES` (1 MiB compressed body),
  `MAX_INPUT_BYTES` (8 MiB raw input), `MAX_DECODED_BYTES` (8 MiB decoded), and
  per-call `limits` that may only tighten the defaults.
- Stable `QrStreamErrorCode`s and typed errors (`QrStreamError`,
  `PayloadTooLargeError`, `WrongKeyError`, `CameraError`, `DecoderError`,
  `RenderError`), each carrying a `recovery` hint, plus `isQrStreamError`.
- `useCameraReader` exposes `start()`, `stop()`, `enabled`, and `starting`;
  camera failures arrive as typed `QrStreamError`s.
- The packaged components accept `strings` overrides (with packaged defaults)
  and a `formatError` prop; accessibility fixes include labelled preview and
  canvas, `role="alert"` errors, and progress announcements.
- `matrixToRGBA` accepts foreground/background colors and `renderQrStream`
  accepts an explicit `size`.
- `docs/integration.md`: PWA/WASM precaching, headless camera lifecycle, limits,
  and error handling for host applications.

### Changed

- The writer budgets post-compression wire bytes rather than only raw input. A
  compressible JSON payload above 1 MiB is now accepted by default.
- The reader accepts up to 8 MiB of decompressed output by default; the wire
  body remains capped at 1 MiB.
- Domain errors are `QrStreamError` subclasses, so `instanceof RangeError` is no
  longer guaranteed.
- `readQrStream` setup failures reject with `CameraError` (the original
  `DOMException` is in `cause`) instead of the raw `DOMException`.
- `MAX_INPUT_BYTES` now documents the 8 MiB raw-input budget instead of acting
  as the 1 MiB raw-input cap; `MAX_WIRE_BYTES` is the transfer budget.

### Compatibility

- The wire format is unchanged. 0.2 and 1.0 exchange plaintext up to 1 MiB and
  encrypted streams in both directions, subject to 0.2's 1 MiB plaintext cap.
- A 0.2 receiver rejects a 1.0 stream whose plaintext exceeds 1 MiB; set
  `limits: { maxInputBytes: 1024 * 1024 }` on the sender for mixed-version
  deployments. See
  [Limits and version compatibility](docs/integration.md#5-limits-and-version-compatibility).

## 0.2.0 — 2026-11-12

### Security

- Bound the receiver's peer-declared `K` and `blockSize`, lock the session
  parameters (`sessionId`, `K`, `blockSize`, `flags`), and reject frames after
  completion. A 21-byte frame can no longer drive unbounded fountain work.
- Stream the 1 MiB decompression budget and abort at the cap instead of
  buffering the whole expansion.
- Authenticate the metadata block as AES-GCM additional authenticated data;
  validate `plainLen`, salt/nonce lengths, and iterations; strip control,
  bidi, and path-separator characters from filenames; reject non-canonical
  varints and trailing metadata bytes.
- Make completion one-shot and memoize the verified result; add a reset
  generation so an in-flight result cannot cross a reset.
- Release the camera when the receiver unmounts during decoder initialization.
- Bind Start to the current writer settings; clear the canvas when the render
  controller stops.
- Add CSP/HSTS, split CI verification from deployment, pin actions to commit
  SHAs, and scope the Cloudflare credentials to the `production` environment.

### Changed

- Encrypted streams are **not wire-compatible with `0.1.x`** because of the
  metadata AAD. Update both devices before transferring.
- `gunzip` caps output at 1 MiB by default.
- `decodeMeta` rejects trailing bytes and non-canonical varints.
- `reader.result()` returns the same cached `Uint8Array` reference on repeat
  calls; treat it as read-only.
- `verify.yml` runs on pull requests; `deploy.yml` runs on pushes to `main` and
  manual dispatch from `main`. A PR is recommended but not required by the
  workflow.

### Fixed

- Camera left live after an unmount during decoder initialization.
- Repeated `onComplete` calls and PBKDF2 work after a completed transfer.
- Stale cleartext writer window after a passphrase change.
- Last QR frame remaining scannable after Stop.
