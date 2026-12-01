import { zipSync } from 'fflate';

export function packPdfZip(
  pdfs: ReadonlyArray<{ name: string; buffer: Buffer }>,
  failureReport?: string,
): Buffer {
  const entries: Record<string, Uint8Array> = Object.create(null);
  const used = new Set<string>();
  for (const pdf of pdfs) {
    let name = pdf.name;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      name = pdf.name.replace(/\.pdf$/i, `_${n}.pdf`);
    }
    used.add(name.toLowerCase());
    entries[name] = pdf.buffer;
  }

  if (failureReport) {
    entries['NOT_GENERATED.txt'] = new TextEncoder().encode(failureReport);
  }

  // PDFs are already compressed internally.
  return Buffer.from(zipSync(entries, { level: 0 }));
}
