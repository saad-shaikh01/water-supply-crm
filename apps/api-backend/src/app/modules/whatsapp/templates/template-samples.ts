import { deflateSync } from 'zlib';
import PDFDocument = require('pdfkit');

/**
 * Sample header files for template submission. Meta shows a reviewer an EXAMPLE of the document/image a
 * template will carry; it must be a real file of the right type. These are generic, brand-free and
 * contain no customer data — generated on demand, nothing is stored.
 */
export interface SampleFile {
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

export function samplePdf(): Promise<SampleFile> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 40 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), mimeType: 'application/pdf', filename: 'sample-document.pdf' }));
    doc.on('error', reject);
    doc.fontSize(16).text('Sample document', { align: 'center' });
    doc.moveDown().fontSize(11).text('This is a sample of the document that is attached to this message.');
    doc.end();
  });
}

// --- minimal PNG encoder (solid colour) -------------------------------------------------------------
const CRC_TABLE = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** 320×240 light-blue RGB PNG. */
export function sampleImage(): SampleFile {
  const w = 320;
  const h = 240;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) {
    row[1 + x * 3] = 0xcf;
    row[2 + x * 3] = 0xe8;
    row[3 + x * 3] = 0xff;
  }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return { buffer: png, mimeType: 'image/png', filename: 'sample-image.png' };
}

export function sampleFor(kind: 'DOCUMENT' | 'IMAGE'): Promise<SampleFile> {
  return kind === 'DOCUMENT' ? samplePdf() : Promise.resolve(sampleImage());
}
