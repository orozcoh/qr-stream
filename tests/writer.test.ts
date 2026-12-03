import { describe, expect, test } from 'vitest';
import { qrCapacity } from '../src/core/capacity';
import { QrStreamError } from '../src/core/errors';
import { decodeMeta } from '../src/core/meta';
import { readVarint } from '../src/core/meta';
import { decodePacket } from '../src/core/packet';
import { createQrStreamReader } from '../src/core/reader';
import { MAX_INPUT_BYTES, MAX_WIRE_BYTES, PRESETS } from '../src/core/types';
import { createQrStreamWriter } from '../src/core/writer';

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** Incompressible, so the writer really produces several blocks. */
function noisy(size: number, seed = 7): Uint8Array {
  const rand = lcg(seed);
  return Uint8Array.from({ length: size }, () => Math.floor(rand() * 256));
}

const take = async <T>(gen: AsyncGenerator<T>, count: number): Promise<T[]> => {
  const out: T[] = [];
  for await (const item of gen) {
    out.push(item);
    if (out.length === count) break;
  }
  return out;
};

describe('createQrStreamWriter', () => {
  test('exposes the QR version and preset that produced the stream', async () => {
    for (const preset of Object.keys(PRESETS) as (keyof typeof PRESETS)[]) {
      const writer = await createQrStreamWriter(new Uint8Array(100), { filename: 'a.json', preset });
      expect(writer.preset).toBe(preset);
      expect(writer.version).toBe(PRESETS[preset].version);
    }
  });

  test('exposes plain, wire, and payload sizes', async () => {
    const writer = await createQrStreamWriter(new Uint8Array(400), { filename: 'a.json', preset: 'fast' });
    expect(writer.plainBytes).toBe(400);
    expect(writer.wireBytes).toBeGreaterThan(0);
    expect(writer.payloadBytes).toBeGreaterThanOrEqual(writer.wireBytes);
    expect(writer.encrypted).toBe(false);
  });

  test('wireBytes is the pre-encryption body and payloadBytes carries the tag', async () => {
    const plain = await createQrStreamWriter(new Uint8Array(400), { filename: 'a.json', preset: 'fast' });
    const sealed = await createQrStreamWriter(new Uint8Array(400), {
      filename: 'a.json',
      preset: 'fast',
      passphrase: 'seven words here',
    });
    expect(sealed.encrypted).toBe(true);
    expect(sealed.wireBytes).toBe(sealed.meta.wireLen);
    expect(sealed.payloadBytes).toBeGreaterThan(sealed.wireBytes + 16);
    expect(plain.wireBytes).toBe(plain.meta.wireLen);
  });

  test('a small payload fits in one block', async () => {
    const writer = await createQrStreamWriter(new Uint8Array(300).fill(65), {
      filename: 'small.json',
      preset: 'fast',
    });
    expect(writer.k).toBe(1);
    expect(writer.meta.plainLen).toBe(300);
    expect(writer.meta.filename).toBe('small.json');
    expect(writer.wireBytes).toBeLessThanOrEqual(MAX_WIRE_BYTES);
    expect(writer.wireBytes).toBe(writer.meta.wireLen);
    expect(writer.payloadBytes).toBeGreaterThan(writer.wireBytes);
  });

  test('blockSize is capacity minus framing for every preset', async () => {
    const expected: Record<string, number> = { fast: 838, balanced: 1253, dense: 1712, extreme: 2933 };
    for (const preset of Object.keys(PRESETS) as (keyof typeof PRESETS)[]) {
      const writer = await createQrStreamWriter(new Uint8Array(100), { filename: 'a.json', preset });
      expect(writer.blockSize).toBe(expected[preset]);
    }
  });

  test('the first packet carries decodable metadata', async () => {
    const writer = await createQrStreamWriter(noisy(3000, 23), {
      filename: 'meta.json',
      preset: 'fast',
    });
    const [first] = await take(writer.packets(), 1);
    const packet = decodePacket(first as Uint8Array);
    expect(packet).not.toBeNull();
    const { value: metaLen, next } = readVarint((packet as NonNullable<typeof packet>).payload, 0);
    const meta = decodeMeta((packet as NonNullable<typeof packet>).payload.subarray(next, next + metaLen));
    expect(meta.filename).toBe('meta.json');
    expect(meta.plainLen).toBe(3000);
    expect(meta.sha256.length).toBe(32);
  });

  test('reports the same sanitized, truncated filename the receiver decodes', async () => {
    const writer = await createQrStreamWriter(noisy(500, 29), {
      // Path separators are stripped and the UTF-8 byte budget is 64.
      filename: `${'é'.repeat(40)}/../<report>.json`,
      preset: 'fast',
    });
    const [first] = await take(writer.packets(), 1);
    const packet = decodePacket(first as Uint8Array) as NonNullable<ReturnType<typeof decodePacket>>;
    const { value: metaLen, next } = readVarint(packet.payload, 0);
    const meta = decodeMeta(packet.payload.subarray(next, next + metaLen));

    expect(writer.meta.filename).toBe(meta.filename);
    expect(new TextEncoder().encode(writer.meta.filename).length).toBeLessThanOrEqual(64);
    expect(writer.meta.filename).not.toMatch(/[/\\]/);
  });

  test('emits every source symbol then repairs', async () => {
    const writer = await createQrStreamWriter(noisy(20000), {
      filename: 'big.json',
      preset: 'fast',
    });
    const packets = await take(writer.packets(), writer.k + 5);
    const decoded = packets.map((p) => decodePacket(p));
    for (let i = 0; i < writer.k; i += 1) expect(decoded[i]?.symbolIdx).toBe(i);
    for (let i = 0; i < 5; i += 1) expect(decoded[writer.k + i]?.symbolIdx).toBe(writer.k + i);
  });

  test('repeats complete packets at symbol rollover and decodes a late join', async () => {
    const input = noisy(900);
    // The session id is pinned: with k = 2 the unfixed rollover repair can
    // degenerate into a singleton that matches the block the wrapped header
    // claims, and the bug only shows when both wrapped symbols are dense.
    const writer = await createQrStreamWriter(input, {
      filename: 'rollover.json',
      preset: 'fast',
      sessionId: 0x5151_ffff,
    });
    expect(writer.k).toBe(2);

    // Emissions 0 through 0x10000 inclusive: the last distinct index (0xfffe),
    // the first wrapped emission (0xffff), and the one after it (0x10000).
    const gen = writer.packets();
    const sourcePackets: Uint8Array[] = [];
    const boundaryPackets: Uint8Array[] = [];
    let emission = 0;
    for await (const packet of gen) {
      if (emission < 2) sourcePackets.push(packet);
      if (emission >= 0xfffe) boundaryPackets.push(packet);
      if (emission === 0x10000) break;
      emission += 1;
    }
    // `break` already closed the generator; the explicit return states the
    // close outright, with the completion value TS requires.
    await gen.return(undefined);

    // Rollover repeats complete packets: the wrapped emissions are byte-for-byte
    // the first two source packets, header and payload alike.
    const wrappedPackets = boundaryPackets.slice(1);
    expect(wrappedPackets).toEqual(sourcePackets);

    // A receiver that joins at the repeated cycle completes from it alone.
    const reader = createQrStreamReader();
    for (const bytes of wrappedPackets) expect(reader.add(bytes)).toBe('accepted');
    const result = await reader.result();
    expect(result?.data).toEqual(input);

    // The header index wraps exactly at the field edge.
    expect(decodePacket(boundaryPackets[0] as Uint8Array)?.symbolIdx).toBe(0xfffe);
    expect(decodePacket(boundaryPackets[1] as Uint8Array)?.symbolIdx).toBe(0);
    expect(decodePacket(boundaryPackets[2] as Uint8Array)?.symbolIdx).toBe(1);
  }, 15000);

  test('every packet payload is exactly blockSize', async () => {
    const writer = await createQrStreamWriter(noisy(5000, 11), {
      filename: 'x.json',
      preset: 'balanced',
    });
    for (const bytes of await take(writer.packets(), writer.k + 3)) {
      expect(decodePacket(bytes)?.payload.length).toBe(writer.blockSize);
    }
  });

  test('rejects input over the cap', async () => {
    const pending = createQrStreamWriter(new Uint8Array(MAX_INPUT_BYTES + 1), {
      filename: 'huge.json',
      preset: 'fast',
    });
    await expect(pending).rejects.toBeInstanceOf(QrStreamError);
    await expect(pending).rejects.toMatchObject({
      code: 'INPUT_TOO_LARGE',
      scope: 'input',
      limit: MAX_INPUT_BYTES,
      recovery: 'change-input',
    });
  });

  test('accepts exactly the cap', async () => {
    const writer = await createQrStreamWriter(new Uint8Array(MAX_INPUT_BYTES), {
      filename: 'edge.json',
      preset: 'fast',
    });
    expect(writer.k).toBeGreaterThan(0);
  });

  test('sets the encrypted flag only when a passphrase is given', async () => {
    const plain = await createQrStreamWriter(new Uint8Array(500), { filename: 'p.json', preset: 'fast' });
    const sealed = await createQrStreamWriter(new Uint8Array(500), {
      filename: 'p.json',
      preset: 'fast',
      passphrase: 'k',
    });
    expect(plain.flags & 2).toBe(0);
    expect(sealed.flags & 2).toBe(2);
    expect(sealed.meta.salt?.length).toBe(16);
    expect(sealed.meta.nonce?.length).toBe(12);
  });

  test('no frame text keeps wire 1 and the current block sizes', async () => {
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
    expect(writer.wireVersion).toBe(2);
    expect(writer.blockSize).toBe(737);
  });

  test('every preset fills the QR capacity at every text length', async () => {
    for (const preset of Object.keys(PRESETS) as (keyof typeof PRESETS)[]) {
      const capacity = qrCapacity(PRESETS[preset].version);
      for (const length of [0, 1, 10, 50, 100]) {
        const writer = await createQrStreamWriter(new Uint8Array(10), {
          filename: 'a.json',
          preset,
          ...(length > 0 ? { frameText: 'a'.repeat(length) } : {}),
        });
        const expectedBlock = capacity - 20 - (length > 0 ? length + 1 : 0);
        expect(writer.blockSize, `${preset}/${length}`).toBe(expectedBlock);

        const [packet] = await take(writer.packets(), 1);
        expect((packet as Uint8Array).length, `${preset}/${length}`).toBe(capacity);
      }
    }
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
});
