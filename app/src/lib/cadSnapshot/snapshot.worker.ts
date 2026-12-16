// Web worker: read a DXF and build the snapshot off the main thread, so a
// 70 MB file doesn't freeze the page. Messages: in { file, previous };
// out { type: 'progress', bytes } … then { type: 'done', snapshot } or { type: 'error', message }.
import { linesFromStream, readDxf } from './dxfReader.ts';
import { buildSnapshot, type Snapshot } from './snapshot.ts';

const ctx = self as unknown as {
  postMessage: (m: unknown) => void;
  onmessage: ((e: MessageEvent<{ file: File; previous: { takenAt: string; references: Snapshot['references'] } | null }>) => void) | null;
};

ctx.onmessage = async (e) => {
  const { file, previous } = e.data;
  try {
    if (!/\.dxf$/i.test(file.name)) throw new Error('Choose a .dxf file.');
    let bytes = 0;
    let last = 0;
    const extract = await readDxf(linesFromStream(file.stream(), (n) => {
      bytes += n;
      if (bytes - last > 2_000_000) { last = bytes; ctx.postMessage({ type: 'progress', bytes }); }
    }));
    if (!extract.version && extract.lines < 10) throw new Error("This doesn't look like an ASCII DXF file.");
    ctx.postMessage({ type: 'progress', bytes: file.size });
    ctx.postMessage({ type: 'done', snapshot: buildSnapshot(extract, previous) });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
