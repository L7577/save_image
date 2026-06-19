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
      if (box.type === 'tkhd') {
        // tkhd: version(1)+flags(3)+creation_time(4/8)+modification_time(4/8)+track_ID(4)
        const ver = view.getUint8(dataOff);
        const idOff = dataOff + 4 + (ver === 1 ? 16 : 8);
        if (readU32(view, idOff) === oldId) {
          writer.setUint32(idOff, newId, false);
        }
      } else if (box.type === 'trex' || box.type === 'tfhd') {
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

// ================================================================
// DASH video+audio muxing
// ================================================================

function muxDashVideoAudio(videoBuf: ArrayBuffer, audioBuf: ArrayBuffer): ArrayBuffer {
  // Strategy: copy video ISOBMFF structure as-is. Insert audio_trak after
  // video_trak. Insert audio_trex inside mvex. Remap only inserted audio data.
  // This preserves all original box offsets/structure of the video file.

  const videoView = new DataView(videoBuf);
  const audioView = new DataView(audioBuf);

  const ftypBox = findBox(videoView, 0, 'ftyp');
  if (!ftypBox) throw new Error('Video m4s missing ftyp box');

  const vMoov = findBox(videoView, 0, 'moov');
  const aMoov = findBox(audioView, 0, 'moov');
  if (!vMoov) throw new Error('Video m4s missing moov box');
  if (!aMoov) throw new Error('Audio m4s missing moov box');

  const moovDS = vMoov.offset + vMoov.headerSize;
  const moovDL = vMoov.size - vMoov.headerSize;

  const vTrak = findBox(videoView, moovDS, 'trak', moovDL);
  const aTrak = findBox(audioView, aMoov.offset + aMoov.headerSize, 'trak', aMoov.size - aMoov.headerSize);
  if (!vTrak) throw new Error('Video m4s missing trak box');
  if (!aTrak) throw new Error('Audio m4s missing trak box');

  const vTid = readTkhdTrackId(videoView, vTrak);
  const aTid = readTkhdTrackId(audioView, aTrak);

  const vMvex = findBox(videoView, moovDS, 'mvex', moovDL);
  const aMvex = findBox(audioView, aMoov.offset + aMoov.headerSize, 'mvex', aMoov.size - aMoov.headerSize);
  let aTrex: BoxInfo | null = null;
  if (aMvex) aTrex = findBox(audioView, aMvex.offset + aMvex.headerSize, 'trex', aMvex.size - aMvex.headerSize);

  // --- Extract & remap audio components ---
  let aTrakD = extractBoxData(audioBuf, aTrak);
  let aTrexD: ArrayBuffer | null = aTrex ? extractBoxData(audioBuf, aTrex) : null;
  if (aTid !== 2) {
    aTrakD = remapTrackIds(aTrakD, aTid, 2);
    if (aTrexD) aTrexD = remapTrackIds(aTrexD, aTid, 2);
  }

  // --- Byte-splicing: build new moov from video moov + insertions ---
  // Insertion points (absolute offsets in videoBuf)
  const insTrak = vTrak.offset + vTrak.size;               // right after video_trak
  const insTrex = vMvex ? vMvex.offset + vMvex.size : 0;    // right before mvex end
  const aTrexBytes = aTrexD ? aTrexD.byteLength : 0;
  const origM = vMoov.size;
  const newM = origM + aTrakD.byteLength + aTrexBytes;

  const mo = new Uint8Array(newM);
  const mwv = new DataView(mo.buffer, mo.byteOffset, mo.byteLength);
  mwv.setUint32(0, newM, false);
  mwv.setUint8(4, 109); mwv.setUint8(5, 111); mwv.setUint8(6, 111); mwv.setUint8(7, 118); // 'moov'

  // Phase A: copy everything up to insertion point 1 (after video_trak)
  const p1Len = insTrak - vMoov.offset;
  mo.set(new Uint8Array(videoBuf, vMoov.offset, p1Len), 8);

  // Phase B: insert audio_trak
  let w = 8 + p1Len;
  mo.set(new Uint8Array(aTrakD), w); w += aTrakD.byteLength;

  if (vMvex && aTrexD) {
    // Phase C: copy from video_trak end to mvex end
    const p2Len = insTrex - insTrak;
    mo.set(new Uint8Array(videoBuf, insTrak, p2Len), w); w += p2Len;
    // Phase D: insert audio_trex inside mvex
    mo.set(new Uint8Array(aTrexD), w); w += aTrexD.byteLength;
    // Phase E: copy remainder after original mvex
    const p3StartInOrig = insTrex - vMoov.offset;
    const p3Len = origM - p3StartInOrig;
    if (p3Len > 0) { mo.set(new Uint8Array(videoBuf, insTrex, p3Len), w); w += p3Len; }
    // Patch mvex size header
    const mvexOff = 8 + (vMvex.offset - vMoov.offset);
    new DataView(mo.buffer, mo.byteOffset + mvexOff, 4).setUint32(0, vMvex.size + aTrexD.byteLength, false);
  } else {
    // Simple case: just copy rest + optionally append trex
    const pRest = origM - p1Len;
    if (pRest > 0) { mo.set(new Uint8Array(videoBuf, insTrak, pRest), w); w += pRest; }
    if (aTrexD) { mo.set(new Uint8Array(aTrexD), w); w += aTrexD.byteLength; }
  }

  let moBuf: ArrayBuffer = mo.buffer.slice(mo.byteOffset, mo.byteOffset + mo.byteLength);
  if (vTid !== 1) moBuf = remapTrackIds(moBuf, vTid, 1);

  // --- Collect & interleave fragments ---
  interface Frag { buf: ArrayBuffer; base: number; vid: boolean; }
  const all: Frag[] = [];

  function collect(buf: ArrayBuffer, view: DataView, moov: BoxInfo, vid: boolean) {
    let off = moov.offset + moov.size;
    while (off + 8 <= buf.byteLength) {
      const b = readBoxHeader(view, off);
      if (!b) break;
      if (b.type === 'moof') {
        const trafOff = b.offset + b.headerSize;
        const trafLen = b.size - b.headerSize;
        const tfdt = findBox(view, trafOff, 'tfdt', trafLen);
        const bt = tfdt ? readTfdtBaseTime(view, tfdt) : 0;
        const md = readBoxHeader(view, b.offset + b.size);
        const end = md && md.type === 'mdat' ? md.offset + md.size : b.offset + b.size;
        all.push({ buf: buf.slice(b.offset, end), base: bt, vid });
        off = end;
      } else { off = b.offset + b.size; }
    }
  }
  collect(videoBuf, videoView, vMoov, true);
  collect(audioBuf, audioView, aMoov, false);
  all.sort((a, b) => a.base - b.base);

  const remapped = all.map(f => {
    let d = f.buf;
    const tid = f.vid ? 1 : 2;
    const sid = f.vid ? (vTid !== 1 ? vTid : 1) : (aTid !== 2 ? aTid : 2);
    return sid !== tid ? remapTrackIds(d, sid, tid) : d;
  });

  // --- Assemble final output ---
  const fd = extractBoxData(videoBuf, ftypBox);
  const ts = fd.byteLength + moBuf.byteLength + remapped.reduce((s, f) => s + f.byteLength, 0);
  const out = new Uint8Array(ts);
  let o = 0;
  out.set(new Uint8Array(fd), o); o += fd.byteLength;
  out.set(new Uint8Array(moBuf), o); o += moBuf.byteLength;
  for (const f of remapped) { out.set(new Uint8Array(f), o); o += f.byteLength; }
  return out.buffer;
}

// ================================================================
// FLV segment download + concat
// ================================================================

async function fetchAndConcatFlv(segmentUrls: string[]): Promise<ArrayBuffer> {
  const parts: ArrayBuffer[] = [];

  for (let i = 0; i < segmentUrls.length; i++) {
    let lastError: Error | null = null;
    let ok = false;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const resp = await fetch(segmentUrls[i]);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        parts.push(buf);
        ok = true;
        break;
      } catch (e) {
        lastError = e instanceof Error ? e : new Error(String(e));
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }

    if (!ok) {
      throw new Error(`Failed to fetch FLV segment ${i + 1}/${segmentUrls.length}: ${lastError?.message}`);
    }
  }

  const totalSize = parts.reduce((s, p) => s + p.byteLength, 0);
  const output = new Uint8Array(totalSize);
  let offset = 0;
  for (const part of parts) {
    output.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }

  return output.buffer;
}

// ================================================================
// Content script message listener for DO_DOWNLOAD_MUX
// ================================================================

async function handleDownloadMux(videoInfo: {
  url: string;
  audioUrl?: string;
  segments?: string[];
  filename: string;
  extension: string;
  width: number;
  height: number;
  fileSize: number;
}): Promise<void> {
  console.log('[MediaDL] downloadAndMux start:', videoInfo.filename, 'height:', videoInfo.height);

  try {
    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'downloading' });

    let videoUrl = videoInfo.url;
    let audioUrl = videoInfo.audioUrl;
    let segments = videoInfo.segments;

    // Re-read latest playinfo from the page to get fresh CDN URLs
    // (prevents downloading stale/expired URLs after auto-play SPA navigation)
    const win = window as any;
    const latestPi = win.__mediaDownloaderPlayinfo || win.__playinfo__;
    if (latestPi?.data && videoInfo.audioUrl) {
      const inner = latestPi.data;
      const result = inner.result || inner;
      const dash = inner.dash || result.dash;
      const dv = (dash?.video || []) as any[];
      const da = (dash?.audio || []) as any[];

      if (dv.length > 0) {
        // Find matching quality by height
        const match = dv.find((vt: any) => (vt.height || 0) === videoInfo.height)
          || dv.reduce((best: any, cur: any) =>
            Math.abs((cur.height || 0) - videoInfo.height) < Math.abs((best.height || 0) - videoInfo.height) ? cur : best
          );
        const bestAudio = da.find((a: any) => a.id === 30280) || da[0];

        if (match?.baseUrl) {
          console.log('[MediaDL] refreshing CDN URLs from latest playinfo');
          videoUrl = match.baseUrl || match.base_url || videoUrl;
          audioUrl = bestAudio?.baseUrl || bestAudio?.base_url || audioUrl;
          console.log('[MediaDL] fresh video URL:', videoUrl.slice(0, 80));
          console.log('[MediaDL] fresh audio URL:', audioUrl?.slice(0, 80));
        } else {
          console.warn('[MediaDL] could not find matching quality in latest playinfo, using cached URLs');
        }
      }
    }

    if (segments && segments.length > 0) {
      const flvBuf = await fetchAndConcatFlv(segments);
      const mime = 'video/x-flv';
      const blob = new Blob([flvBuf], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      chrome.runtime.sendMessage({ type: 'VIDEO_BLOB_URL', blobUrl, filename: videoInfo.filename });
      setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
      chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'complete' });
      console.log('[MediaDL] FLV complete:', videoInfo.filename, `(${(flvBuf.byteLength / 1048576).toFixed(1)}MB)`);
      return;
    }

    if (!audioUrl) {
      throw new Error('Not a DASH or FLV video — use direct download');
    }

    // DASH: download video + audio as TWO separate playable files (no muxing)
    const baseFn = videoInfo.filename.replace(/\.mp4$/i, '');
    console.log('[MediaDL] fetching video m4s:', videoUrl.slice(0,80));
    const videoResp = await fetch(videoUrl);
    if (!videoResp.ok) throw new Error(`Video fetch: HTTP ${videoResp.status}`);
    const vBlob = new Blob([await videoResp.arrayBuffer()], { type: 'video/mp4' });
    const vBlobUrl = URL.createObjectURL(vBlob);
    chrome.runtime.sendMessage({ type: 'VIDEO_BLOB_URL', blobUrl: vBlobUrl, filename: baseFn + ' [video].mp4' });
    setTimeout(() => URL.revokeObjectURL(vBlobUrl), 120000);
    console.log('[MediaDL] video part done');

    console.log('[MediaDL] fetching audio m4s:', audioUrl.slice(0,80));
    const audioResp = await fetch(audioUrl);
    if (!audioResp.ok) throw new Error(`Audio fetch: HTTP ${audioResp.status}`);
    const aBlob = new Blob([await audioResp.arrayBuffer()], { type: 'audio/mp4' });
    const aBlobUrl = URL.createObjectURL(aBlob);
    chrome.runtime.sendMessage({ type: 'VIDEO_BLOB_URL', blobUrl: aBlobUrl, filename: baseFn + ' [audio].m4a' });
    setTimeout(() => URL.revokeObjectURL(aBlobUrl), 120000);
    console.log('[MediaDL] audio part done');

    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'complete' });
    console.log('[MediaDL] DASH done: video + audio downloaded separately');
    return;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[MediaDL] downloadAndMux error:', msg);
    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: msg });
  }
}

chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  console.log('[MediaDL] content script onMessage:', msg.type);
  if (msg.type === 'DO_DOWNLOAD_MUX') {
    console.log('[MediaDL] DO_DOWNLOAD_MUX received:', msg.videoInfo?.filename, msg.videoInfo?.url?.slice(0, 60));
    handleDownloadMux(msg.videoInfo);
    sendResponse({ ok: true });
    return true;
  }
});
