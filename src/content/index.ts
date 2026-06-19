/**
 * Content script — runs in MAIN world (see manifest.json: world: "MAIN").
 * Directly patches window.fetch to intercept Bilibili playurl API response.
 * No DOM injection needed — avoids CSP restrictions entirely.
 */
const KEY = '/x/player/playurl';
const origFetch = window.fetch;
console.log('[MediaDL] content script loaded, patching fetch...');
window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
  const url = typeof input === 'string' ? input : (input as Request).url || String(input);
  const promise = origFetch.call(this, input as RequestInfo, init);
  if (url.indexOf(KEY) !== -1) {
    console.log('[MediaDL] intercepted playurl request:', url.slice(0, 80));
    promise.then((resp) => {
      try {
        resp.clone().json().then((d: unknown) => {
          console.log('[MediaDL] playurl response stored');
          (window as any).__mediaDownloaderPlayinfo = d;
        }).catch(() => {});
      } catch {}
    });
  }
  return promise;
};

// ================================================================
// ISOBMFF (MP4) box utilities for DASH muxing
// ================================================================

interface BoxInfo {
  offset: number;
  size: number;
  type: string;
  headerSize: number;
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

function readBoxHeader(view: DataView, offset: number): BoxInfo | null {
  if (offset + 8 > view.byteLength) return null;
  let size = readU32(view, offset);
  const type = String.fromCharCode(
    view.getUint8(offset + 4), view.getUint8(offset + 5),
    view.getUint8(offset + 6), view.getUint8(offset + 7),
  );
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > view.byteLength) return null;
    const hi = readU32(view, offset + 8);
    const lo = readU32(view, offset + 12);
    size = hi * 4294967296 + lo;
    headerSize = 16;
  } else if (size === 0) {
    size = view.byteLength - offset;
  }
  return { offset, size, type, headerSize };
}

function findBox(view: DataView, start: number, boxType: string, boxSize?: number): BoxInfo | null {
  const end = boxSize !== undefined ? start + boxSize : view.byteLength;
  let offset = start;
  while (offset + 8 <= end) {
    const box = readBoxHeader(view, offset);
    if (!box || box.offset + box.size > end) break;
    if (box.type === boxType) return box;
    offset = box.offset + box.size;
  }
  return null;
}

function findBoxes(view: DataView, start: number, boxType: string, boxSize?: number): BoxInfo[] {
  const result: BoxInfo[] = [];
  const end = boxSize !== undefined ? start + boxSize : view.byteLength;
  let offset = start;
  while (offset + 8 <= end) {
    const box = readBoxHeader(view, offset);
    if (!box || box.offset + box.size > end) break;
    if (box.type === boxType) result.push(box);
    offset = box.offset + box.size;
  }
  return result;
}

function extractBoxData(buffer: ArrayBuffer, box: BoxInfo): ArrayBuffer {
  return buffer.slice(box.offset, box.offset + box.size);
}

function readTfdtBaseTime(view: DataView, box: BoxInfo): number {
  const ver = view.getUint8(box.offset + box.headerSize);
  if (ver === 1) {
    const hi = readU32(view, box.offset + box.headerSize + 4);
    const lo = readU32(view, box.offset + box.headerSize + 8);
    return hi * 4294967296 + lo;
  }
  return readU32(view, box.offset + box.headerSize + 4);
}

function readTkhdTrackId(view: DataView, box: BoxInfo): number {
  const ver = view.getUint8(box.offset + box.headerSize);
  const idOffset = box.offset + box.headerSize + 4 + (ver === 1 ? 16 : 8);
  return readU32(view, idOffset);
}

function remapTrackIds(buffer: ArrayBuffer, oldId: number, newId: number): ArrayBuffer {
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);
  const writer = new DataView(out.buffer, out.byteOffset, out.byteLength);

  function walk(start: number, size: number) {
    let offset = start;
    const end = start + size;
    while (offset + 8 <= end) {
      const box = readBoxHeader(view, offset);
      if (!box || box.offset + box.size > end) break;
      const dataOff = box.offset + box.headerSize;
      const isTkhd = box.type === 'tkhd';
      const isTrex = box.type === 'trex';
      const isTfhd = box.type === 'tfhd';
      if (isTkhd || isTrex || isTfhd) {
        const idOff = dataOff + 4;
        if (readU32(view, idOff) === oldId) {
          writer.setUint32(idOff, newId, false);
        }
      }
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf'].includes(box.type)) {
        walk(box.offset + box.headerSize, box.size - box.headerSize);
      }
      offset = box.offset + box.size;
    }
  }
  walk(0, buffer.byteLength);
  return out.buffer;
}
