import { describe, expect, test } from 'vitest';
import { WrongKeyError } from '../src/core/errors';
import { decodePacket, encodePacket } from '../src/core/packet';
import { createQrStreamReader } from '../src/core/reader';
import { createQrStreamWriter } from '../src/core/writer';

async function collect(writer: Awaited<ReturnType<typeof createQrStreamWriter>>, count: number) {
  const out: Uint8Array[] = [];
  for await (const p of writer.packets()) {
    out.push(p);
    if (out.length === count) break;
  }
  return out;
}

const json = new TextEncoder().encode(
  JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ id: i, name: `item-${i}`, ok: true }))),
);

describe('createQrStreamReader', () => {
  test('a foreign QR code is invalid', () => {
    const reader = createQrStreamReader();
    expect(reader.add(new TextEncoder().encode('https://example.com'))).toBe('invalid');
  });

  test('the same symbol twice is a duplicate', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast' });
    const [first] = await collect(writer, 1);
    const reader = createQrStreamReader();
    expect(reader.add(first as Uint8Array)).toBe('accepted');
    expect(reader.add(first as Uint8Array)).toBe('duplicate');
  });

  test('a second session is rejected as stale', async () => {
    const a = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 111 });
    const b = await createQrStreamWriter(json, { filename: 'b.json', preset: 'fast', sessionId: 222 });
    const [fromA] = await collect(a, 1);
    const [fromB] = await collect(b, 1);
    const reader = createQrStreamReader();
    expect(reader.add(fromA as Uint8Array)).toBe('accepted');
    expect(reader.add(fromB as Uint8Array)).toBe('stale-session');
    expect(reader.sessionId()).toBe(111);
  });

  test('reconstructs out of order with 30% dropped', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'data.json', preset: 'fast' });
    const packets = await collect(writer, Math.ceil(writer.k * 2));
    const kept = packets.filter((_, i) => i % 10 !== 3);
    const reader = createQrStreamReader();
    for (const p of kept.reverse()) reader.add(p);

    const result = await reader.result();
    expect(result).not.toBeNull();
    expect(new TextDecoder().decode((result as { data: Uint8Array }).data)).toBe(new TextDecoder().decode(json));
    expect((result as { meta: { filename: string } }).meta.filename).toBe('data.json');
  });

  test('an encrypted stream needs the passphrase, and retries without re-receiving', async () => {
    const writer = await createQrStreamWriter(json, {
      filename: 'secret.json',
      preset: 'fast',
      passphrase: 'blue seven kilo',
    });
    const reader = createQrStreamReader();
    for (const p of await collect(writer, writer.k)) reader.add(p);

    expect(reader.progress().solved).toBe(writer.k);
    expect(reader.progress().received).toBe(writer.k);
    await expect(reader.result('wrong')).rejects.toBeInstanceOf(WrongKeyError);

    const retried = await reader.result('blue seven kilo');
    expect(retried).not.toBeNull();
    expect(new TextDecoder().decode((retried as { data: Uint8Array }).data)).toBe(new TextDecoder().decode(json));
  });

  test('reset forgets the session', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 5 });
    const [first] = await collect(writer, 1);
    const reader = createQrStreamReader();
    reader.add(first as Uint8Array);
    reader.reset();
    expect(reader.sessionId()).toBeNull();
    expect(reader.progress()).toEqual({ solved: 0, k: 0, received: 0 });
  });

  test('received counts distinct symbols, not duplicates', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast' });
    const [packet] = await collect(writer, 1);
    const reader = createQrStreamReader();

    expect(reader.add(packet as Uint8Array)).toBe('accepted');
    expect(reader.add(packet as Uint8Array)).toBe('duplicate');
    expect(reader.progress().received).toBe(1);
  });

  test('result is null until complete', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast' });
    const [first] = await collect(writer, 1);
    const reader = createQrStreamReader();
    reader.add(first as Uint8Array);
    expect(await reader.result()).toBeNull();
  });

  test('a corrupted payload is reported, not silently returned', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 9 });
    const packets = await collect(writer, writer.k);
    const reader = createQrStreamReader();

    // Flip a byte inside block 0 and re-seal the frame, so it passes the CRC
    // gate and reaches the fountain decoder as genuine-looking data.
    const head = decodePacket(packets[0] as Uint8Array);
    if (head === null) throw new Error('expected a valid first packet');
    const payload = new Uint8Array(head.payload);
    payload[40] = (payload[40] ?? 0) ^ 0xff;
    reader.add(encodePacket({ ...head, payload }));

    for (const p of packets.slice(1)) reader.add(p);
    await expect(reader.result()).rejects.toMatchObject({ code: 'PAYLOAD_CORRUPT', recovery: 'rescan' });
  });

  test('tampering with an encrypted filename fails authentication', async () => {
    const writer = await createQrStreamWriter(json, {
      filename: 'secret.json',
      preset: 'fast',
      passphrase: 'blue seven kilo',
      sessionId: 12,
    });
    const packets = await collect(writer, writer.k);
    const head = decodePacket(packets[0] as Uint8Array);
    if (head === null) throw new Error('expected a valid first packet');

    // The body is varint(metaLen) || meta || wire; the metadata is a one-byte
    // version, a one-byte filename length, then the filename.
    const payload = new Uint8Array(head.payload);
    payload[3] = (payload[3] ?? 0) ^ 0x01;

    const reader = createQrStreamReader();
    reader.add(encodePacket({ ...head, payload }));
    for (const p of packets.slice(1)) reader.add(p);
    await expect(reader.result('blue seven kilo')).rejects.toBeInstanceOf(WrongKeyError);
  });

  test('a second result() returns the same reference and post-completion frames are duplicates', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 21 });
    const packets = await collect(writer, writer.k + 1);
    const reader = createQrStreamReader();
    for (const p of packets.slice(0, writer.k)) reader.add(p);

    const first = await reader.result();
    const second = await reader.result();
    expect(first).not.toBeNull();
    expect(second?.data).toBe(first?.data);
    expect(reader.add(packets[writer.k] as Uint8Array)).toBe('duplicate');
  });

  test('reset while a result is in flight discards the stale result', async () => {
    const writer = await createQrStreamWriter(json, {
      filename: 'secret.json',
      preset: 'fast',
      passphrase: 'blue seven kilo',
      sessionId: 22,
    });
    const packets = await collect(writer, writer.k);
    const reader = createQrStreamReader();
    for (const p of packets) reader.add(p);

    const pending = reader.result('blue seven kilo');
    reader.reset();
    await expect(pending).resolves.toBeNull();
  });

  test('streamInfo is null until the first frame is accepted', async () => {
    const writer = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast' });
    const [first] = await collect(writer, 1);
    const reader = createQrStreamReader();

    expect(reader.streamInfo()).toBeNull();
    expect(reader.add(first as Uint8Array)).toBe('accepted');
    expect(reader.streamInfo()).toEqual({ wireVersion: 1, encrypted: false, frameText: '' });
  });

  test('streamInfo reports the public label and encryption from the first frame', async () => {
    const writer = await createQrStreamWriter(json, {
      filename: 'secret.json',
      preset: 'fast',
      passphrase: 'blue seven kilo',
      frameText: '  Scan   me  ',
    });
    const [first] = await collect(writer, 1);
    const reader = createQrStreamReader();

    expect(reader.add(first as Uint8Array)).toBe('accepted');
    expect(reader.streamInfo()).toEqual({ wireVersion: 2, encrypted: true, frameText: 'Scan me' });
  });

  test('streamInfo is cleared by reset and unchanged by duplicates or stale frames', async () => {
    const writer = await createQrStreamWriter(json, {
      filename: 'a.json',
      preset: 'fast',
      sessionId: 41,
      frameText: 'hello',
    });
    const other = await createQrStreamWriter(json, { filename: 'b.json', preset: 'fast', sessionId: 42 });
    const [first] = await collect(writer, 1);
    const [foreign] = await collect(other, 1);
    const reader = createQrStreamReader();

    expect(reader.add(first as Uint8Array)).toBe('accepted');
    expect(reader.add(first as Uint8Array)).toBe('duplicate');
    expect(reader.add(foreign as Uint8Array)).toBe('stale-session');
    expect(reader.streamInfo()).toEqual({ wireVersion: 2, encrypted: false, frameText: 'hello' });

    reader.reset();
    expect(reader.streamInfo()).toBeNull();
  });

  test('reconstructs a wire 2 stream with 100 bytes of text', async () => {
    const writer = await createQrStreamWriter(json, {
      filename: 'text.json',
      preset: 'fast',
      frameText: 'A'.repeat(100),
    });
    expect(writer.blockSize).toBe(737);
    const reader = createQrStreamReader();
    for (const p of await collect(writer, writer.k)) expect(reader.add(p)).toBe('accepted');
    const result = await reader.result();
    expect(new TextDecoder().decode(result?.data)).toBe(new TextDecoder().decode(json));
  });

  test('a wire 2 stream does not disturb an existing wire 1 session', async () => {
    const v1 = await createQrStreamWriter(json, { filename: 'a.json', preset: 'fast', sessionId: 31 });
    const v2 = await createQrStreamWriter(json, {
      filename: 'a.json',
      preset: 'fast',
      sessionId: 31,
      frameText: 'hi',
    });
    const [first] = await collect(v1, 1);
    const [second] = await collect(v2, 1);
    const reader = createQrStreamReader();
    expect(reader.add(first as Uint8Array)).toBe('accepted');
    expect(reader.add(second as Uint8Array)).toBe('invalid');
  });

  test('the default reader accepts a payload above the legacy 1 MiB cap', async () => {
    const record = { name: 'repeated row', values: [1, 2, 3] };
    const size = JSON.stringify(record).length;
    const payload = new TextEncoder().encode(
      JSON.stringify({ rows: Array.from({ length: Math.ceil(1_100_000 / size) }, () => record) }),
    );
    expect(payload.length).toBeGreaterThan(1024 * 1024);

    const writer = await createQrStreamWriter(payload, { filename: 'large.json', preset: 'fast' });
    const reader = createQrStreamReader();
    let emitted = 0;
    for await (const packet of writer.packets()) {
      reader.add(packet);
      if (reader.progress().solved === writer.k) break;
      emitted += 1;
      if (emitted > writer.k * 20) break;
    }

    const result = await reader.result();
    expect(result?.data.length).toBe(payload.length);
  });
});
