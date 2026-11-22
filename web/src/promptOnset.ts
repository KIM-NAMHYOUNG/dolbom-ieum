// Local neural TTS emits canonical 16-bit mono WAV. Remove only its effectively
// silent lead-in. Preserve 50 ms before even a two-count PCM sample.
export async function trimWavLeadIn(blob: Blob): Promise<Blob> {
  if (!["audio/wav", "audio/x-wav", "audio/wave"].includes(blob.type) || blob.size < 46) return blob;
  const headerSize = 44;
  const prefix = await blob.slice(0, headerSize + 96_000).arrayBuffer();
  const view = new DataView(prefix);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(4, true) + 8 !== blob.size
    || view.getUint32(8) !== 0x57415645 || view.getUint32(12) !== 0x666d7420
    || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1
    || view.getUint16(22, true) !== 1 || view.getUint16(32, true) !== 2
    || view.getUint16(34, true) !== 16 || view.getUint32(36) !== 0x64617461
    || view.getUint32(40, true) !== blob.size - headerSize || blob.size % 2) return blob;

  const rate = view.getUint32(24, true);
  if (rate < 8000 || rate > 96000 || view.getUint32(28, true) !== rate * 2) return blob;
  const frames = Math.min(Math.floor(rate * 0.5), (prefix.byteLength - headerSize) / 2);
  let onset = 0;
  while (onset < frames && Math.abs(view.getInt16(headerSize + onset * 2, true)) <= 1) onset++;
  if (onset === frames || onset < rate * 0.12) return blob;

  const removed = 2 * Math.max(0, onset - Math.ceil(rate * 0.05));
  const header = prefix.slice(0, headerSize);
  const sizes = new DataView(header);
  sizes.setUint32(4, blob.size - 8 - removed, true);
  sizes.setUint32(40, blob.size - headerSize - removed, true);
  return new Blob([header, blob.slice(headerSize + removed)], { type: blob.type });
}
