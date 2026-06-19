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
  const videoView = new DataView(videoBuf);
  const audioView = new DataView(audioBuf);

  const ftyp = findBox(videoView, 0, 'ftyp');
  if (!ftyp) throw new Error('Video m4s missing ftyp box');

  const videoMoov = findBox(videoView, 0, 'moov');
  const audioMoov = findBox(audioView, 0, 'moov');
  if (!videoMoov) throw new Error('Video m4s missing moov box');
  if (!audioMoov) throw new Error('Audio m4s missing moov box');

  const moovDataStart = videoMoov.offset + videoMoov.headerSize;
  const moovDataSize = videoMoov.size - videoMoov.headerSize;

  const videoTrak = findBox(videoView, moovDataStart, 'trak', moovDataSize);
  const audioTrak = findBox(audioView, audioMoov.offset + audioMoov.headerSize, 'trak', audioMoov.size - audioMoov.headerSize);
  if (!videoTrak) throw new Error('Video m4s moov missing trak');
  if (!audioTrak) throw new Error('Audio m4s moov missing trak');

  const videoTrackId = readTkhdTrackId(videoView, videoTrak);
  const audioTrackId = readTkhdTrackId(audioView, audioTrak);

  const videoMvex = findBox(videoView, moovDataStart, 'mvex', moovDataSize);
  const audioMvex = findBox(audioView, audioMoov.offset + audioMoov.headerSize, 'mvex', audioMoov.size - audioMoov.headerSize);

  let audioTrexBox: BoxInfo | null = null;
  if (audioMvex) {
    audioTrexBox = findBox(audioView, audioMvex.offset + audioMvex.headerSize, 'trex', audioMvex.size - audioMvex.headerSize);
  }

  // Remap track IDs in individual components BEFORE assembly
  let vTrakData: ArrayBuffer = extractBoxData(videoBuf, videoTrak);
  let aTrakData: ArrayBuffer = extractBoxData(audioBuf, audioTrak);
  let aTrexData: ArrayBuffer | null = audioTrexBox ? extractBoxData(audioBuf, audioTrexBox) : null;

  if (videoTrackId !== 1) {
    vTrakData = remapTrackIds(vTrakData, videoTrackId, 1);
  }
  if (audioTrackId !== 2) {
    aTrakData = remapTrackIds(aTrakData, audioTrackId, 2);
    if (aTrexData) aTrexData = remapTrackIds(aTrexData, audioTrackId, 2);
  }

  // Extract mvhd from video moov (unchanged)
  const videoMvhd = findBox(videoView, moovDataStart, 'mvhd', moovDataSize);
  const mvhdData: ArrayBuffer = videoMvhd ? extractBoxData(videoBuf, videoMvhd) : new ArrayBuffer(0);

  // Video mvex inner (mehd + trex), used unchanged
  const vMvexInnerOff = videoMvex ? videoMvex.offset + videoMvex.headerSize : 0;
  const vMvexInnerSize = videoMvex ? videoMvex.size - videoMvex.headerSize : 0;

  // Build new mvex = original mvex inner + audio trex
  const newMvexInner = vMvexInnerSize + (aTrexData ? aTrexData.byteLength : 0);
  const newMvexTotal = 8 + newMvexInner;

  // Build new moov: mvhd + video_trak(remapped) + audio_trak(remapped) + new_mvex
  const newMoovInner = mvhdData.byteLength + vTrakData.byteLength + aTrakData.byteLength + newMvexTotal;
  const totalMoovSize = 8 + newMoovInner;
  const moovOut = new Uint8Array(totalMoovSize);
  const moovWriter = new DataView(moovOut.buffer, moovOut.byteOffset, moovOut.byteLength);

  moovWriter.setUint32(0, totalMoovSize, false);
  moovWriter.setUint8(4, 'm'.charCodeAt(0));
  moovWriter.setUint8(5, 'o'.charCodeAt(0));
  moovWriter.setUint8(6, 'o'.charCodeAt(0));
  moovWriter.setUint8(7, 'v'.charCodeAt(0));

  let writeOff = 8;
  moovOut.set(new Uint8Array(mvhdData), writeOff); writeOff += mvhdData.byteLength;
  moovOut.set(new Uint8Array(vTrakData), writeOff); writeOff += vTrakData.byteLength;
  moovOut.set(new Uint8Array(aTrakData), writeOff); writeOff += aTrakData.byteLength;

  // Write new mvex box
  const mvexWriter = new DataView(moovOut.buffer, moovOut.byteOffset + writeOff, newMvexTotal);
  mvexWriter.setUint32(0, newMvexTotal, false);
  mvexWriter.setUint8(4, 'm'.charCodeAt(0));
  mvexWriter.setUint8(5, 'v'.charCodeAt(0));
  mvexWriter.setUint8(6, 'e'.charCodeAt(0));
  mvexWriter.setUint8(7, 'x'.charCodeAt(0));
  if (videoMvex) {
    moovOut.set(new Uint8Array(videoBuf, vMvexInnerOff, vMvexInnerSize), writeOff + 8);
  }
  if (aTrexData) {
    moovOut.set(new Uint8Array(aTrexData), writeOff + 8 + vMvexInnerSize);
  }
  writeOff += newMvexTotal;

  const moovBuf: ArrayBuffer = moovOut.buffer.slice(moovOut.byteOffset, moovOut.byteOffset + moovOut.byteLength);

  // Collect fragments
  interface Fragment {
    data: ArrayBuffer;
    baseTime: number;
    isVideo: boolean;
  }
  const fragments: Fragment[] = [];

  const videoFragStart = videoMoov.offset + videoMoov.size;
  let videoFragOff = videoFragStart;
  while (videoFragOff + 8 <= videoBuf.byteLength) {
    const box = readBoxHeader(videoView, videoFragOff);
    if (!box) break;
    if (box.type === 'moof') {
      const trafStart = box.offset + box.headerSize;
      const trafSize = box.size - box.headerSize;
      const tfdt = findBox(videoView, trafStart, 'tfdt', trafSize);
      const baseTime = tfdt ? readTfdtBaseTime(videoView, tfdt) : 0;
      const mdat = readBoxHeader(videoView, box.offset + box.size);
      const fragEnd = mdat && mdat.type === 'mdat' ? mdat.offset + mdat.size : box.offset + box.size;
      const fragData = videoBuf.slice(box.offset, fragEnd);
      fragments.push({ data: fragData, baseTime, isVideo: true });
      videoFragOff = fragEnd;
    } else {
      videoFragOff = box.offset + box.size;
    }
  }

  const audioFragStart = audioMoov.offset + audioMoov.size;
  let audioFragOff = audioFragStart;
  while (audioFragOff + 8 <= audioBuf.byteLength) {
    const box = readBoxHeader(audioView, audioFragOff);
    if (!box) break;
    if (box.type === 'moof') {
      const trafStart = box.offset + box.headerSize;
      const trafSize = box.size - box.headerSize;
      const tfdt = findBox(audioView, trafStart, 'tfdt', trafSize);
      const baseTime = tfdt ? readTfdtBaseTime(audioView, tfdt) : 0;
      const mdat = readBoxHeader(audioView, box.offset + box.size);
      const fragEnd = mdat && mdat.type === 'mdat' ? mdat.offset + mdat.size : box.offset + box.size;
      const fragData = audioBuf.slice(box.offset, fragEnd);
      fragments.push({ data: fragData, baseTime, isVideo: false });
      audioFragOff = fragEnd;
    } else {
      audioFragOff = box.offset + box.size;
    }
  }

  fragments.sort((a, b) => a.baseTime - b.baseTime);

  const remappedFragments = fragments.map((frag) => {
    let buf = frag.data;
    const targetId = frag.isVideo ? 1 : 2;
    const sourceId = frag.isVideo
      ? (videoTrackId !== 1 ? videoTrackId : 1)
      : (audioTrackId !== 2 ? audioTrackId : 2);
    if (sourceId !== targetId) {
      buf = remapTrackIds(buf, sourceId, targetId);
    }
    return buf;
  });

  const ftypData = extractBoxData(videoBuf, ftyp);
  const totalSize = ftypData.byteLength + moovBuf.byteLength
    + remappedFragments.reduce((s, f) => s + f.byteLength, 0);

  const output = new Uint8Array(totalSize);
  let outOff = 0;
  output.set(new Uint8Array(ftypData), outOff); outOff += ftypData.byteLength;
  output.set(new Uint8Array(moovBuf), outOff); outOff += moovBuf.byteLength;
  for (const frag of remappedFragments) {
    output.set(new Uint8Array(frag), outOff); outOff += frag.byteLength;
  }

  return output.buffer;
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

    let resultBuf: ArrayBuffer;

    if (segments && segments.length > 0) {
      resultBuf = await fetchAndConcatFlv(segments);
    } else if (audioUrl) {
      const videoResp = await fetch(videoUrl);
      if (!videoResp.ok) throw new Error(`Video fetch failed: HTTP ${videoResp.status}`);
      const videoBuf = await videoResp.arrayBuffer();

      const audioResp = await fetch(audioUrl);
      if (!audioResp.ok) throw new Error(`Audio fetch failed: HTTP ${audioResp.status}`);
      const audioBuf = await audioResp.arrayBuffer();

      chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'merging' });

      resultBuf = muxDashVideoAudio(videoBuf, audioBuf);
    } else {
      throw new Error('Not a DASH or FLV video — use direct download');
    }

    // Send blob URL to SW so it can use chrome.downloads.download (supports subdirs)
    const mimeType = videoInfo.extension === 'flv' ? 'video/x-flv' : 'video/mp4';
    const blob = new Blob([resultBuf], { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);
    chrome.runtime.sendMessage({ type: 'VIDEO_BLOB_URL', blobUrl, filename: videoInfo.filename });
    setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
    console.log('[MediaDL] downloadAndMux complete:', videoInfo.filename, `(${(resultBuf.byteLength / 1048576).toFixed(1)}MB)`);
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
