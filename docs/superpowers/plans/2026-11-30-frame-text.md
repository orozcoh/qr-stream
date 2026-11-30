# Frame Text (wire 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put an optional 1–100-byte human-readable prefix at the start of every QR frame, so a generic scanner shows prose before the binary, without changing the QR version or breaking no-text streams.

**Architecture:** A new wire version 2 lays out `text || 0x00 || header || payload || crc32`. Empty text keeps wire 1 byte-for-byte. The reader tries wire 1, then wire 2. The text is dynamic, so `blockSize = capacity − 21 − n`; only the payload shrinks.

**Tech Stack:** TypeScript, Vitest, `qrcode-generator`, React 18/19, api-extractor.

**Spec:** `docs/superpowers/specs/2026-11-30-frame-text-design.md`

## Global Constraints

- Wire 2 text is **1–100 UTF-8 bytes**; empty/undefined emits wire 1 unchanged.
- `blockSize = qrCapacity(version) − 21 − n` for wire 2; `− 20` for wire 1.
- CRC-32 covers every byte before the CRC, including the text and NUL.
- The QR version, ECC level (L), preset fps, and metadata block do not change.
- `src/core` stays DOM-free.
- Do not merge this branch to `dev`.
- Keep the wire 1 output byte-identical: existing fixtures and the frozen 0.2 reader must keep passing.

## Review Focus

- Text containing `0x00`, controls, or bidi characters must never move the terminator or the header offset.
- Text that starts with `QS` must not be mistaken for a wire 1 packet.
- Exactly 100 bytes and a multi-byte code point at the boundary must truncate cleanly.
- Empty or whitespace-only text must produce the current wire 1 bytes, not wire 2 with an empty slot.
- A malicious wire 2 frame with a NUL at 0, a NUL past 100, or a `blockSize` that does not fit the frame must be rejected as an erasure.

---

### Task 1: Frame-text normalization

**Files:**
- Create: `src/core/text.ts`
- Modify: `src/core/meta.ts` (remove the local `truncateUtf8`, import it)
- Modify: `src/core/types.ts` (add `MAX_FRAME_TEXT_BYTES`)
- Test: `tests/text.test.ts`

**Interfaces:**
- Produces: `normalizeFrameText(text: string | undefined): Uint8Array`
- Produces: `truncateUtf8(text: string, maxBytes: number): Uint8Array`
- Produces: `MAX_FRAME_TEXT_BYTES = 100`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, test } from 'vitest';
import { normalizeFrameText } from '../src/core/text';
import { MAX_FRAME_TEXT_BYTES } from '../src/core/types';

describe('normalizeFrameText', () => {
  test('undefined, empty, and whitespace-only text is empty', () => {
    expect(normalizeFrameText(undefined).length).toBe(0);
    expect(normalizeFrameText('').length).toBe(0);
    expect(normalizeFrameText('   \n\t ').length).toBe(0);
  });

  test('strips controls, NUL, and bidi overrides', () => {
    const bytes = normalizeFrameText('a\u0000b\u202ec\u2066d');
    expect(new TextDecoder().decode(bytes)).toBe('a b c d');
  });

  test('collapses whitespace and trims', () => {
    expect(new TextDecoder().decode(normalizeFrameText('  hello\n\n world  '))).toBe('hello world');
  });

  test('truncates to 100 UTF-8 bytes on a code-point boundary', () => {
    const ascii = normalizeFrameText('a'.repeat(MAX_FRAME_TEXT_BYTES + 1));
    expect(ascii.length).toBe(MAX_FRAME_TEXT_BYTES);

    const accented = normalizeFrameText('é'.repeat(60));
    expect(accented.length).toBe(MAX_FRAME_TEXT_BYTES);
    expect(new TextDecoder().decode(accented)).toBe('é'.repeat(50));

    const emoji = normalizeFrameText('😀'.repeat(30));
    expect(emoji.length).toBe(100);
    expect(new TextDecoder().decode(emoji)).toBe('😀'.repeat(25));
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm vitest run tests/text.test.ts`
Expected: FAIL — module `../src/core/text` does not exist.

- [ ] **Step 3: Implement**

Move `truncateUtf8` from `src/core/meta.ts` into `src/core/text.ts` (same body), export it, and have `meta.ts` import it. Add:

```ts
const UNSAFE_FRAME_TEXT = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function normalizeFrameText(text: string | undefined): Uint8Array {
  if (text === undefined) return new Uint8Array(0);
  const cleaned = text.replace(UNSAFE_FRAME_TEXT, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length === 0 ? new Uint8Array(0) : truncateUtf8(cleaned, MAX_FRAME_TEXT_BYTES);
}
```

Add to `types.ts`:

```ts
/** Largest readable prefix a wire 2 frame can carry, in UTF-8 bytes. */
export const MAX_FRAME_TEXT_BYTES = 100;
```

- [ ] **Step 4: Run the test and the meta tests**

Run: `pnpm vitest run tests/text.test.ts tests/meta.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/text.ts src/core/meta.ts src/core/types.ts tests/text.test.ts
git commit -m "feat(core): normalize optional frame text"
```

---

### Task 2: Packet codec wire 2

**Files:**
- Modify: `src/core/packet.ts`
- Test: `tests/packet.test.ts`
- Test: `tests/fuzz/packet.test.ts`

**Interfaces:**
- Consumes: `MAX_FRAME_TEXT_BYTES`
- Produces: `Packet.frameText?: Uint8Array`
- `encodePacket(packet)` writes wire 2 when `frameText.length > 0`, wire 1 otherwise.
- `decodePacket(bytes)` tries wire 1 at offset 0, then wire 2 at `n + 1`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/packet.test.ts`:

```ts
const text = new TextEncoder().encode('QR Stream transfer — open the app');

test('round-trips a wire 2 packet and its text', () => {
  const packet = sample({ version: 2, frameText: text });
  const decoded = decodePacket(encodePacket(packet));
  expect(decoded?.version).toBe(2);
  expect(decoded?.frameText).toEqual(text);
  expect(decoded?.payload).toEqual(packet.payload);
});

test('a wire 2 packet with 100 bytes of text round-trips', () => {
  const frameText = new Uint8Array(100).fill(0x41);
  expect(decodePacket(encodePacket(sample({ version: 2, frameText })))?.frameText).toEqual(frameText);
});

test('text starting with QS is not mistaken for wire 1', () => {
  const frameText = new TextEncoder().encode('QS is fine');
  expect(decodePacket(encodePacket(sample({ version: 2, frameText })))?.frameText).toEqual(frameText);
});

test('a flipped text byte fails the CRC', () => {
  const bytes = encodePacket(sample({ version: 2, frameText: text }));
  bytes[2] = (bytes[2] ?? 0) ^ 0x01;
  expect(decodePacket(bytes)).toBeNull();
});

test('more than 100 bytes of text is rejected by the encoder', () => {
  expect(() => encodePacket(sample({ version: 2, frameText: new Uint8Array(101) }))).toThrow();
});

test('a wire 2 frame with no text is not accepted', () => {
  const bytes = encodePacket(sample({ version: 2, frameText: new Uint8Array([0]) }));
  expect(decodePacket(bytes)).toBeNull(); // first NUL at 0 is not a valid prefix
});
```

Note: the last test relies on the parser requiring `n >= 1`; construct it by hand rather than making `encodePacket` emit it.

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm vitest run tests/packet.test.ts`
Expected: FAIL — `frameText` is not a field and wire 2 is not encoded.

- [ ] **Step 3: Implement**

- Add `frameText?: Uint8Array` to `Packet`.
- In `encodePacket`, compute `offset = frameText.length > 0 ? frameText.length + 1 : 0`, write the text and `0x00`, write the header at `offset`, and CRC over `bytes.subarray(0, offset + HEADER_SIZE + payload.length)`.
- Throw `QrStreamError('INVALID_ARGUMENT', 'frameText exceeds 100 bytes')` above the cap.
- Extract a private `decodeAt(bytes, offset): Packet | null` from the current body, parameterized by offset.
- `decodePacket`: try `decodeAt(bytes, 0)`; if it returns a packet, return it. Otherwise scan `bytes[1..100]` for the first `0x00`; if found at `n`, call `decodeAt(bytes, n + 1)` and attach `frameText = bytes.slice(0, n)`.
- Require `n >= 1 && n <= MAX_FRAME_TEXT_BYTES`.

- [ ] **Step 4: Add the v2 fuzz property**

In `tests/fuzz/packet.test.ts`, add an arbitrary that appends `fc.uint8Array({ minLength: 1, maxLength: 100 })` as `frameText` and `version: 2`, then:

```ts
test('wire 2 never throws and round-trips its text', () => {
  fc.assert(
    fc.property(packetFields, fc.uint8Array({ minLength: 1, maxLength: 100 }), (packet, frameText) => {
      const decoded = decodePacket(encodePacket({ ...packet, version: 2, frameText }));
      expect(decoded?.frameText).toEqual(frameText);
    }),
  );
});
```

Also keep the existing wire 1 properties untouched.

- [ ] **Step 5: Run the packet and fuzz tests**

Run: `pnpm vitest run tests/packet.test.ts tests/fuzz/packet.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/packet.ts tests/packet.test.ts tests/fuzz/packet.test.ts
git commit -m "feat(core): add wire 2 packet codec"
```

---

### Task 3: Writer

**Files:**
- Modify: `src/core/writer.ts`
- Test: `tests/writer.test.ts`

**Interfaces:**
- `WriterOptions.frameText?: string`
- `QrStreamWriter.frameText: string`
- `QrStreamWriter.wireVersion: 1 | 2`
- `blockSize = qrCapacity(version) − FRAME_OVERHEAD − (hasText ? textBytes.length + 1 : 0)`

- [ ] **Step 1: Write the failing tests**

```ts
test('no frame text keeps wire 1 and today’s block sizes', async () => {
  const expected: Record<string, number> = { fast: 838, balanced: 1253, dense: 1712, extreme: 2933 };
  for (const preset of Object.keys(PRESETS) as (keyof typeof PRESETS)[]) {
    const writer = await createQrStreamWriter(new Uint8Array(100), { filename: 'a.json', preset });
    expect(writer.wireVersion).toBe(1);
    expect(writer.frameText).toBe('');
    expect(writer.blockSize).toBe(expected[preset]);
  }
});

test('frame text selects wire 2 and shrinks the block by text + NUL', async () => {
  const writer = await createQrStreamWriter(new Uint8Array(100), {
    filename: 'a.json',
    preset: 'fast',
    frameText: 'hello',
  });
  expect(writer.wireVersion).toBe(2);
  expect(writer.frameText).toBe('hello');
  expect(writer.blockSize).toBe(838 - 6);
  const [first] = await take(writer.packets(), 1);
  const packet = decodePacket(first as Uint8Array);
  expect(packet?.version).toBe(2);
  expect(new TextDecoder().decode(packet?.frameText)).toBe('hello');
  expect(packet?.payload.length).toBe(writer.blockSize);
});

test('100 bytes of frame text still fits the fast preset', async () => {
  const writer = await createQrStreamWriter(new Uint8Array(100), {
    filename: 'a.json',
    preset: 'fast',
    frameText: 'a'.repeat(100),
  });
  expect(writer.blockSize).toBe(737);
  expect(writer.wireVersion).toBe(2);
});

test('frame text is normalized and truncated before it reaches the packet', async () => {
  const writer = await createQrStreamWriter(new Uint8Array(100), {
    filename: 'a.json',
    preset: 'fast',
    frameText: `  bad\u0000text ${'é'.repeat(60)}  `,
  });
  expect(writer.frameText).toContain('bad text');
  expect(new TextEncoder().encode(writer.frameText).length).toBeLessThanOrEqual(100);
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm vitest run tests/writer.test.ts`
Expected: FAIL — `wireVersion`, `frameText`, and the block-size change do not exist.

- [ ] **Step 3: Implement**

- Import `normalizeFrameText`.
- Compute `textBytes`, `hasText`, `wireVersion`, and the new `blockSize` before `k`.
- Add `frameText` and `wireVersion` to the returned writer.
- Pass `version: wireVersion` and `...(hasText ? { frameText: textBytes } : {})` to `encodePacket`.
- Keep `payloadBytes`, `meta`, `flags`, and the crypto pipeline unchanged.

- [ ] **Step 4: Run the writer tests**

Run: `pnpm vitest run tests/writer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/writer.ts tests/writer.test.ts
git commit -m "feat(core): emit wire 2 frames when frame text is set"
```

---

### Task 4: Reader and limits

**Files:**
- Modify: `src/core/reader.ts`
- Test: `tests/reader.test.ts`
- Test: `tests/hardening.test.ts`
- Test: `tests/fixtures/v0.2/interop.test.ts`

**Interfaces:**
- `MAX_SOURCE_BLOCKS` is recomputed from `qrCapacity(20) − 20 − 100 − 1 = 737`.
- Accepts wire versions 1 and 2; locks the version for the session.

- [ ] **Step 1: Write the failing tests**

Add to `tests/reader.test.ts`:

```ts
test('reconstructs a wire 2 stream with 100 bytes of text', async () => {
  const writer = await createQrStreamWriter(json, {
    filename: 'text.json',
    preset: 'fast',
    frameText: 'QR Stream transfer — open the QR Stream app to receive',
  });
  const reader = createQrStreamReader();
  for (const p of await collect(writer, writer.k)) expect(reader.add(p)).toBe('accepted');
  const result = await reader.result();
  expect(new TextDecoder().decode(result?.data)).toBe(new TextDecoder().decode(json));
});

test('a wire 2 stream does not disturb an existing wire 1 session', async () => {
  const v1 = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 31 });
  const v2 = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 31, frameText: 'hi' });
  const [first] = await collect(v1, 1);
  const [second] = await collect(v2, 1);
  const reader = createQrStreamReader();
  expect(reader.add(first as Uint8Array)).toBe('accepted');
  expect(reader.add(second as Uint8Array)).toBe('invalid');
});
```

Change the hardening test `rejects an unknown wire version` to `version: 3`. Add:

```ts
test('rejects a wire 2 frame whose text exceeds 100 bytes', () => {
  const bytes = new Uint8Array(1 + 102 + 16 + 32 + 4);
  bytes[101] = 0x00;
  bytes[102] = 0x51;
  bytes[103] = 0x53;
  expect(decodePacket(bytes)).toBeNull();
});

test('rejects a wire 2 frame with a NUL at offset 0', () => {
  const bytes = encodePacket({ ...valid, version: 2, frameText: new Uint8Array([0, 0]) });
  expect(decodePacket(bytes)).toBeNull();
});
```

Add to the interop test:

```ts
test('a wire 2 stream is not readable by the frozen 0.2 reader', async () => {
  const writer = await createQrStreamWriter(makePayload(4096), {
    filename: 'text.bin',
    preset: 'fast',
    sessionId: SESSION_ID,
    frameText: 'hello',
    limits: { maxInputBytes: 1024 * 1024 },
  });
  const reader = createLegacyReader();
  for (const packet of await sourcePackets(writer)) expect(reader.add(packet)).toBe('invalid');
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm vitest run tests/reader.test.ts tests/hardening.test.ts tests/fixtures/v0.2/interop.test.ts`
Expected: FAIL — wire 2 is rejected and `MAX_SOURCE_BLOCKS` is too small for the new minimum block.

- [ ] **Step 3: Implement**

- Import `MAX_FRAME_TEXT_BYTES`.
- Replace `WIRE_VERSION` with `SUPPORTED_WIRE_VERSIONS = new Set([1, 2])`.
- In `isPlausible`, reject a version/layout mismatch: v1 without text, v2 with text.
- Lock `packet.version` in `lockedVersion`; a later mismatch is `invalid`.
- `MIN_PRESET_BLOCK_SIZE = qrCapacity(PRESETS.fast.version) − FRAME_OVERHEAD − MAX_FRAME_TEXT_BYTES − 1`.
- Keep `MAX_BLOCK_SIZE` and the stream budget unchanged.

- [ ] **Step 4: Run the reader, hardening, and interop tests**

Run: `pnpm vitest run tests/reader.test.ts tests/hardening.test.ts tests/fixtures/v0.2/interop.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/reader.ts tests/reader.test.ts tests/hardening.test.ts tests/fixtures/v0.2/interop.test.ts
git commit -m "feat(core): read wire 1 and wire 2 frames"
```

---

### Task 5: Public API and React sender

**Files:**
- Modify: `src/index.ts`
- Modify: `src/react/useQrStreamWriter.ts`
- Modify: `src/react/QrStreamSender.tsx`
- Modify: `src/react/strings.ts`
- Test: `tests/useQrStreamWriter.test.tsx`
- Test: `tests/react.test.ts` or `tests/react-a11y.test.tsx`

**Interfaces:**
- `MAX_FRAME_TEXT_BYTES` exported from the main entry.
- `UseQrStreamWriterOptions.frameText?: string`
- `QrStreamSenderProps.frameText?: string`
- `QrStreamStrings.frameText` and `QrStreamStrings.frameTextHint`

- [ ] **Step 1: Write the failing tests**

In `tests/useQrStreamWriter.test.tsx`, add a test that a `frameText` change rebuilds the writer and an empty value stays wire 1. Use the existing render hook pattern.

In `tests/react.test.ts`, add:

```tsx
test('typing a public message rebuilds the writer with wire 2', async () => {
  // Render QrStreamSender, choose a file, type into the public-message input,
  // then assert the writer snapshot (or the visible estimate) reflects wire 2.
});
```

Prefer asserting the input exists and is labelled; the wire-level behavior is already covered by Task 3.

- [ ] **Step 2: Run and confirm failure**

Run: `pnpm vitest run tests/useQrStreamWriter.test.tsx tests/react.test.ts`
Expected: FAIL — no `frameText` option or input.

- [ ] **Step 3: Implement**

- Export `MAX_FRAME_TEXT_BYTES` from `src/index.ts`.
- Add `frameText` to `UseQrStreamWriterOptions`, its destructure, its `settingsKey` deps, and the `createQrStreamWriter` call.
- In `QrStreamSender`, add the prop, internal state, prop-sync effect, and the hook argument.
- Render a labelled text input in the settings block, using `maxLength={MAX_FRAME_TEXT_BYTES}` and the new strings.
- Add the two default strings.

- [ ] **Step 4: Run the React tests and the API report**

Run: `pnpm vitest run tests/useQrStreamWriter.test.tsx tests/react.test.ts tests/react-a11y.test.tsx`
Then: `pnpm api:build`
Expected: PASS; `api/*.api.md` (or the configured report paths) updated.

- [ ] **Step 5: Commit**

```bash
git add src/index.ts src/react tests/useQrStreamWriter.test.tsx tests/react.test.ts tests/react-a11y.test.tsx api
git commit -m "feat(react): expose frame text on the sender"
```

---

### Task 6: Documentation and changelog

**Files:**
- Modify: `docs/wire-format.md`
- Modify: `docs/integration.md`
- Modify: `docs/threat-model.md`
- Modify: `docs/migration-0.2-to-1.0.md`
- Modify: `docs/performance.md`
- Modify: `README.md`
- Modify: `AGENTS.md`
- Modify: `skills/qr-stream/SKILL.md`
- Modify: `CHANGELOG.md`
- Modify: `package.json` (version `1.0.0-rc.4`)
- Test: `tests/docs.test.ts`

- [ ] **Step 1: Update the wire-format document**

Add a “Version 2 — frame text” section with the layout, the `blockSize` formula, the CRC coverage, the first-NUL rule, and the `MAX_SOURCE_BLOCKS` change. Update the v1 `MAX_SOURCE_BLOCKS` line from 1252 to 1424.

- [ ] **Step 2: Update the guides**

- `integration.md`: writer option, React prop, empty→wire 1, public/unauthenticated warning, 1.0 interop paragraph.
- `threat-model.md`: a “Frame text” subsection; 1252→1424; “a 21-byte frame” → “a tiny frame”.
- `migration-0.2-to-1.0.md`: 1.0 reads wire 1 and 2; old receivers read no-text streams.
- `performance.md`: the 100-byte cost at `fast` (~12%, ~1424 symbols).
- `README.md`: feature bullet, API example, preset table note, version table, interop paragraph, 1252→1424 where it means the text case.
- `AGENTS.md`: replace “keep the wire format unchanged” with “wire changes require a version bump, a design doc, and a frozen fixture”; add `frameText` to the React example; update the compatibility bullet.
- `skills/qr-stream/SKILL.md`: `frameText` in the writer snippet; clarify the “do not change the wire format” pitfall.
- `CHANGELOG.md`: a `1.0.0-rc.4` entry at the top.
- `package.json`: `"version": "1.0.0-rc.4"`.

- [ ] **Step 3: Add a docs drift term**

Add `frameText` to `tests/docs.test.ts`’s covered terms.

- [ ] **Step 4: Run docs tests and formatting**

Run: `pnpm vitest run tests/docs.test.ts`
Run: `pnpm format:check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add docs README.md AGENTS.md skills/qr-stream/SKILL.md CHANGELOG.md package.json tests/docs.test.ts
git commit -m "docs: document frame text and wire 2"
```

---

### Task 7: Full verification and manual scanner matrix

- [ ] **Step 1: Run the full gate**

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm demo:build
pnpm lint
pnpm api:check
pnpm check:size
```

Expected: all pass. If `check:size` reports a tiny increase, confirm it is within the existing budget before changing it.

- [ ] **Step 2: Manual scanner matrix (human)**

Run `pnpm demo:dev`, open Send, choose a small file, set the public message to 100 ASCII bytes, start the stream, and scan with:

- iPhone Camera
- Google Lens
- a ZXing-based scanner

Record for each: does the prose appear, and how much garbage follows? Repeat at 10 and 50 bytes. Note any scanner that shows nothing. Put the result in the rc.4 release notes.

- [ ] **Step 3: Commit any verification fixes**

```bash
git status --short
git add <changed files>
git commit -m "test: verify frame text across presets and scanners"
```

- [ ] **Step 4: Stop**

Do not merge to `dev`. The branch is ready for a one-week rc.4 soak; `1.0.0` follows after the soak.

---

## Self-review

- Spec coverage: wire 2 layout, dynamic length, empty→wire 1, reader dual-read, CRC coverage, security notes, API, docs, manual matrix, soak.
- Type consistency: `frameText` is a string on the writer/options/props, `Uint8Array` on the internal `Packet`; `wireVersion` is `1 | 2`.
- Review Focus: each line is pinned by a test in Tasks 1–4, except the scanner-refusal risk, which is Task 7 Step 2.
- Proportion: the plan carries decisions and tests, not full implementations.
