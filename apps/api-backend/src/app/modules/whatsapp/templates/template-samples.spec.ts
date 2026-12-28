import { inflateSync } from 'zlib';
import { sampleFor, sampleImage, samplePdf } from './template-samples';

describe('template sample files', () => {
  it('sample PDF is a real PDF', async () => {
    const f = await samplePdf();
    expect(f.mimeType).toBe('application/pdf');
    expect(f.buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(f.buffer.subarray(-8).toString()).toContain('%%EOF');
    expect(f.buffer.length).toBeGreaterThan(300);
  });

  it('sample image is a valid PNG (signature, IHDR dimensions, decompressible pixel data)', () => {
    const f = sampleImage();
    expect(f.mimeType).toBe('image/png');
    expect([...f.buffer.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(f.buffer.readUInt32BE(16)).toBe(320);
    expect(f.buffer.readUInt32BE(20)).toBe(240);
    const idatAt = f.buffer.indexOf('IDAT');
    const len = f.buffer.readUInt32BE(idatAt - 4);
    const raw = inflateSync(f.buffer.subarray(idatAt + 4, idatAt + 4 + len));
    expect(raw.length).toBe(240 * (1 + 320 * 3));
    expect(f.buffer.subarray(-12, -8).toString('hex')).toBe('00000000'); // IEND length 0
  });

  it('sampleFor picks by header kind', async () => {
    expect((await sampleFor('DOCUMENT')).mimeType).toBe('application/pdf');
    expect((await sampleFor('IMAGE')).mimeType).toBe('image/png');
  });
});
