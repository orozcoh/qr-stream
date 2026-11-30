import { describe, expect, test } from 'vitest';
import { decodePacket } from '../../../src/core/packet';
import { createQrStreamReader } from '../../../src/core/reader';
import fixture from './wire2.json';

const payload = new Uint8Array(Buffer.from(fixture.payloadBase64, 'base64'));
const packets = fixture.packets.map((packet) => new Uint8Array(Buffer.from(packet, 'base64')));

describe('wire 2 frozen fixture', () => {
  test('the frozen packets still carry the frame text and wire version', () => {
    for (const packet of packets) {
      const decoded = decodePacket(packet);
      expect(decoded).not.toBeNull();
      expect(decoded?.version).toBe(2);
      expect(new TextDecoder().decode(decoded?.frameText)).toBe(fixture.frameText);
    }
  });

  test('the frozen packets reconstruct the payload', async () => {
    const reader = createQrStreamReader();
    for (const packet of packets) expect(reader.add(packet)).toBe('accepted');

    const result = await reader.result();
    expect(result?.data).toEqual(payload);
  });
});
