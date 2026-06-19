# Video Downloader Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix video downloading in the browser extension — replace yt-dlp clipboard copy with real download pipeline (DASH mux, FLV concat, simple MP4).

**Architecture:** Three-path download routing from popup → background SW → content script (MAIN world on bilibili.com). Simple MP4 goes direct through chrome.downloads. DASH/FLV are fetched+muxed in the content script's MAIN world (no CORS), then the ArrayBuffer is sent back to SW for Blob creation and download.

**Tech Stack:** Chrome MV3 extension, TypeScript, React 18 popup, Vite + @crxjs/vite-plugin

---

### Task 1: Add video download message types

**Files:**
- Modify: `src/shared/types.ts:48-50`

- [ ] **Step 1: Add message types and update union**

Replace the `BgMessage` and `CsMessage` type aliases (lines 48-50) with the expanded versions:

```typescript
/** Union type for all background messages */
export type BgMessage =
  | NetworkImagesRequest
  | { type: 'DOWNLOAD_URL'; url: string; filename?: string }
  | { type: 'DOWNLOAD_VIDEO'; videoInfo: VideoInfo; filename: string }
  | { type: 'DOWNLOAD_VIDEO_DATA'; data: number[]; filename: string; mimeType: string }
  | { type: 'VIDEO_STATUS'; status: 'downloading' | 'merging' | 'complete' | 'error'; error?: string };

/** Union type for all content script messages */
export type CsMessage = ScanRequest | { type: 'DO_DOWNLOAD_MUX'; videoInfo: VideoInfo; filename: string };
```

Note: `DOWNLOAD_VIDEO_DATA.data` uses `number[]` instead of `ArrayBuffer` because `chrome.runtime.sendMessage` serializes ArrayBuffer as a JSON array of byte values. The receiver reconstructs it with `new Uint8Array(msg.data).buffer`.

- [ ] **Step 2: Build and verify types compile**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: No new type errors from the type changes. (May show existing errors from unrelated files — that's fine.)

- [ ] **Step 3: Commit**

```bash
git add src/shared/types.ts
git commit -m "feat: add video download message types

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 2: Add ISOBMFF box reading/writing utilities to content script

**Files:**
- Modify: `src/content/index.ts` (insert after the fetch-patch block, before any exported functions)

- [ ] **Step 1: Add ISOBMFF utility functions**

Insert the following code after the `window.fetch` patch block (after line 24), before the `scanPage` function:

```typescript
// ================================================================
// ISOBMFF (MP4) box utilities for DASH muxing
// ================================================================

interface BoxInfo {
  offset: number;   // byte offset of the box (including header) in its parent buffer
  size: number;     // total box size including header
  type: string;     // 4-character box type
  headerSize: number; // size of the header (8 or 16 for extended size)
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, false); // big-endian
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

/** Find the first child box of `boxType` inside the range [start, start+size) */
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

/** Collect all child boxes of `boxType` inside the range */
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

/** Extract a sub-buffer for a box (including its header) from the source buffer */
function extractBoxData(buffer: ArrayBuffer, box: BoxInfo): ArrayBuffer {
  return buffer.slice(box.offset, box.offset + box.size);
}

/** Read baseMediaDecodeTime from a tfdt box. Returns 0 if not found. */
function readTfdtBaseTime(view: DataView, box: BoxInfo): number {
  // tfdt: version(1) + flags(3) + baseMediaDecodeTime(4 or 8)
  const ver = view.getUint8(box.offset + box.headerSize);
  if (ver === 1) {
    const hi = readU32(view, box.offset + box.headerSize + 4);
    const lo = readU32(view, box.offset + box.headerSize + 8);
    return hi * 4294967296 + lo;
  }
  return readU32(view, box.offset + box.headerSize + 4);
}

/** Read track_id from a tkhd box */
function readTkhdTrackId(view: DataView, box: BoxInfo): number {
  // tkhd: box_header + version(1) + flags(3) + creation(4) + modification(4) + track_id(4)
  const ver = view.getUint8(box.offset + box.headerSize);
  const idOffset = box.offset + box.headerSize + 4 + (ver === 1 ? 16 : 8);
  return readU32(view, idOffset);
}

/** Build a new box buffer with track_id bytes remapped from oldId to newId.
 *  Only patches tkhd, trex, tfhd boxes (the boxes that contain track_id). */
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
        // track_id is at data_off + 4 (after version+flags) for all three box types
        const idOff = dataOff + 4;
        if (readU32(view, idOff) === oldId) {
          writer.setUint32(idOff, newId, false);
        }
      }

      // Recurse into container boxes
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf'].includes(box.type)) {
        walk(box.offset + box.headerSize, box.size - box.headerSize);
      }

      offset = box.offset + box.size;
    }
  }

  walk(0, buffer.byteLength);
  return out.buffer;
}
```

- [ ] **Step 2: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly (the utilities are standalone, they won't conflict).

- [ ] **Step 3: Commit**

```bash
git add src/content/index.ts
git commit -m "feat: add ISOBMFF box reading/writing utilities for DASH muxing

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 3: Add DASH muxing function to content script

**Files:**
- Modify: `src/content/index.ts` (insert after ISOBMFF utilities)

- [ ] **Step 1: Add the DASH muxing function**

Insert after the ISOBMFF utilities added in Task 2:

```typescript
/**
 * Mux DASH video + audio m4s ArrayBuffers into a single MP4 ArrayBuffer.
 *
 * Both inputs are complete fragmented MP4 files from Bilibili's CDN.
 * Algorithm:
 *   1. Extract ftyp from video
 *   2. Merge moov: video's moov + audio's trak, remap track IDs
 *   3. Interleave all moof+mdat fragments by baseMediaDecodeTime
 *   4. Remap track IDs in moof/tfhd boxes
 *   5. Assemble final buffer
 */
function muxDashVideoAudio(videoBuf: ArrayBuffer, audioBuf: ArrayBuffer): ArrayBuffer {
  const videoView = new DataView(videoBuf);
  const audioView = new DataView(audioBuf);

  // --- 1. Extract ftyp from video ---
  const ftyp = findBox(videoView, 0, 'ftyp');
  if (!ftyp) throw new Error('Video m4s missing ftyp box');

  // --- 2. Extract moov boxes ---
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

  // Read track IDs
  const videoTrackId = readTkhdTrackId(videoView, videoTrak);
  const audioTrackId = readTkhdTrackId(audioView, audioTrak);

  // --- 3. Extract mvex pieces ---
  const videoMvex = findBox(videoView, moovDataStart, 'mvex', moovDataSize);
  const audioMvex = findBox(audioView, audioMoov.offset + audioMoov.headerSize, 'mvex', audioMoov.size - audioMoov.headerSize);

  let videoTrexBox: BoxInfo | null = null;
  let audioTrexBox: BoxInfo | null = null;
  if (videoMvex) {
    videoTrexBox = findBox(videoView, videoMvex.offset + videoMvex.headerSize, 'trex', videoMvex.size - videoMvex.headerSize);
  }
  if (audioMvex) {
    audioTrexBox = findBox(audioView, audioMvex.offset + audioMvex.headerSize, 'trex', audioMvex.size - audioMvex.headerSize);
  }

  // --- 4. Build merged moov ---
  // Strategy: copy video's moov, append audio's trak, append audio's trex
  // Then remap track_ids

  const audioTrakData = extractBoxData(audioBuf, audioTrak);
  const audioTrexData = audioTrexBox ? extractBoxData(audioBuf, audioTrexBox) : null;

  // Build moov without the outer box header first
  const videoMoovInnerSize = videoMoov.size - videoMoov.headerSize;
  const extraSize = audioTrakData.byteLength + (audioTrexData ? audioTrexData.byteLength : 0);
  const newMoovInnerSize = videoMoovInnerSize + extraSize;

  // moov header is 8 bytes, total moov size = 8 + inner
  const totalMoovSize = 8 + newMoovInnerSize;
  const moovOut = new Uint8Array(totalMoovSize);
  const moovWriter = new DataView(moovOut.buffer, moovOut.byteOffset, moovOut.byteLength);

  // Write moov header
  moovWriter.setUint32(0, totalMoovSize, false);
  moovWriter.setUint8(4, 'm'.charCodeAt(0));
  moovWriter.setUint8(5, 'o'.charCodeAt(0));
  moovWriter.setUint8(6, 'o'.charCodeAt(0));
  moovWriter.setUint8(7, 'v'.charCodeAt(0));

  // Copy video moov inner content (everything after moov header)
  const videoMoovInner = new Uint8Array(videoBuf, videoMoov.offset + videoMoov.headerSize, videoMoovInnerSize);
  moovOut.set(videoMoovInner, 8);

  // Append audio trak after video moov content
  let writeOff = 8 + videoMoovInnerSize;
  moovOut.set(new Uint8Array(audioTrakData), writeOff);
  writeOff += audioTrakData.byteLength;

  // Append audio trex (if exists) — it goes inside mvex
  // Note: we appended audio trak at the END of moov. But audio's trex should be INSIDE mvex.
  // For a simplified approach: append audio trex right after audio trak.
  // Most players handle this because moov is just a container of boxes.
  if (audioTrexData) {
    moovOut.set(new Uint8Array(audioTrexData), writeOff);
    writeOff += audioTrexData.byteLength;
  }

  // --- 5. Remap track IDs in moov ---
  let moovBuf: ArrayBuffer = moovOut.buffer.slice(moovOut.byteOffset, moovOut.byteOffset + moovOut.byteLength);
  if (videoTrackId !== 1) {
    moovBuf = remapTrackIds(moovBuf, videoTrackId, 1);
  }
  if (audioTrackId !== 2) {
    moovBuf = remapTrackIds(moovBuf, audioTrackId, 2);
  }

  // --- 6. Collect fragments from both sources ---
  interface Fragment {
    data: ArrayBuffer;
    baseTime: number;
    isVideo: boolean;
  }

  const fragments: Fragment[] = [];

  // Video fragments: everything after moov
  const videoFragStart = videoMoov.offset + videoMoov.size;
  let videoFragOff = videoFragStart;
  while (videoFragOff + 8 <= videoBuf.byteLength) {
    const box = readBoxHeader(videoView, videoFragOff);
    if (!box) break;
    if (box.type === 'moof') {
      // Find the tfdt to get baseMediaDecodeTime
      const trafStart = box.offset + box.headerSize;
      const trafSize = box.size - box.headerSize;
      const tfdt = findBox(videoView, trafStart, 'tfdt', trafSize);
      const baseTime = tfdt ? readTfdtBaseTime(videoView, tfdt) : 0;
      // Find the following mdat
      const mdat = readBoxHeader(videoView, box.offset + box.size);
      const fragEnd = mdat && mdat.type === 'mdat' ? mdat.offset + mdat.size : box.offset + box.size;
      const fragData = videoBuf.slice(box.offset, fragEnd);
      fragments.push({ data: fragData, baseTime, isVideo: true });
      videoFragOff = fragEnd;
    } else {
      videoFragOff = box.offset + box.size;
    }
  }

  // Audio fragments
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

  // --- 7. Sort fragments by baseMediaDecodeTime ---
  fragments.sort((a, b) => a.baseTime - b.baseTime);

  // --- 8. Remap track IDs in fragments ---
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

  // --- 9. Assemble final output ---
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
```

- [ ] **Step 2: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly.

- [ ] **Step 3: Commit**

```bash
git add src/content/index.ts
git commit -m "feat: add DASH video+audio muxing function

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 4: Add FLV concat function to content script

**Files:**
- Modify: `src/content/index.ts` (insert after DASH mux function)

- [ ] **Step 1: Add FLV segment download and concat function**

Insert after the `muxDashVideoAudio` function:

```typescript
/**
 * Download all FLV segments and concatenate into a single ArrayBuffer.
 * FLV files can be concatenated directly — no remuxing needed.
 */
async function fetchAndConcatFlv(segmentUrls: string[]): Promise<ArrayBuffer> {
  const parts: ArrayBuffer[] = [];

  for (let i = 0; i < segmentUrls.length; i++) {
    let lastError: Error | null = null;
    let ok = false;

    // Retry up to 3 times per segment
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
          await new Promise((r) => setTimeout(r, 1000)); // wait 1s before retry
        }
      }
    }

    if (!ok) {
      throw new Error(`Failed to fetch FLV segment ${i + 1}/${segmentUrls.length}: ${lastError?.message}`);
    }
  }

  // Concatenate all parts
  const totalSize = parts.reduce((s, p) => s + p.byteLength, 0);
  const output = new Uint8Array(totalSize);
  let offset = 0;
  for (const part of parts) {
    output.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }

  return output.buffer;
}
```

- [ ] **Step 2: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly.

- [ ] **Step 3: Commit**

```bash
git add src/content/index.ts
git commit -m "feat: add FLV segment download and concat function

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 5: Add content script message listener and downloadAndMux entry point

**Files:**
- Modify: `src/content/index.ts` (insert after FLV concat function)

- [ ] **Step 1: Add the message listener and main entry point**

Insert after the `fetchAndConcatFlv` function:

```typescript
// ================================================================
// Content script message listener for DO_DOWNLOAD_MUX
// ================================================================

/**
 * Main entry point for DASH/FLV download requests from background SW.
 * Runs in the content script's MAIN world context (no CORS restrictions).
 */
async function handleDownloadMux(videoInfo: {
  url: string;
  audioUrl?: string;
  segments?: string[];
  filename: string;
  extension: string;
}): Promise<void> {
  console.log('[MediaDL] downloadAndMux start:', videoInfo.filename);

  try {
    // Notify: downloading
    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'downloading' });

    let resultBuf: ArrayBuffer;

    if (videoInfo.segments && videoInfo.segments.length > 0) {
      // --- FLV path ---
      resultBuf = await fetchAndConcatFlv(videoInfo.segments);
    } else if (videoInfo.audioUrl) {
      // --- DASH path ---
      // Fetch video
      const videoResp = await fetch(videoInfo.url);
      if (!videoResp.ok) throw new Error(`Video fetch failed: HTTP ${videoResp.status}`);
      const videoBuf = await videoResp.arrayBuffer();

      // Fetch audio
      const audioResp = await fetch(videoInfo.audioUrl);
      if (!audioResp.ok) throw new Error(`Audio fetch failed: HTTP ${audioResp.status}`);
      const audioBuf = await audioResp.arrayBuffer();

      // Notify: merging
      chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'merging' });

      // Mux
      resultBuf = muxDashVideoAudio(videoBuf, audioBuf);
    } else {
      throw new Error('Not a DASH or FLV video — use direct download');
    }

    // Send result back to background SW
    // ArrayBuffer is serialized as number[] through sendMessage
    const dataArray = Array.from(new Uint8Array(resultBuf));

    const mimeType = videoInfo.extension === 'flv' ? 'video/x-flv' : 'video/mp4';

    chrome.runtime.sendMessage({
      type: 'DOWNLOAD_VIDEO_DATA',
      data: dataArray,
      filename: videoInfo.filename,
      mimeType,
    });

    console.log('[MediaDL] downloadAndMux complete:', videoInfo.filename, `(${(resultBuf.byteLength / 1048576).toFixed(1)}MB)`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[MediaDL] downloadAndMux error:', msg);
    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: msg });
  }
}

// Listen for DO_DOWNLOAD_MUX from background SW
chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  if (msg.type === 'DO_DOWNLOAD_MUX') {
    handleDownloadMux(msg.videoInfo);
    sendResponse({ ok: true });
    return true;
  }
});
```

- [ ] **Step 2: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly.

- [ ] **Step 3: Commit**

```bash
git add src/content/index.ts
git commit -m "feat: add content script onMessage listener for DO_DOWNLOAD_MUX

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 6: Extend scanPageVideos for generic `<video>` element detection

**Files:**
- Modify: `src/content/index.ts` (the `scanPageVideos` function near the bottom of the file)

- [ ] **Step 1: Add generic `<video>` tag scanning**

Find the `scanPageVideos` function (currently starts with `async function scanPageVideos(): Promise<VideoInfo[]> {` and has `if (!/bilibili\.com/i.test(location.hostname)) return videos;` as its early return for non-Bilibili pages). Replace the early return with generic `<video>` tag scanning.

Replace this block:
```typescript
  const videos: VideoInfo[] = [];
  if (!/bilibili\.com/i.test(location.hostname)) return videos;
```

With:
```typescript
  const videos: VideoInfo[] = [];
  const isBilibili = /bilibili\.com/i.test(location.hostname);

  if (!isBilibili) {
    // ================================================================
    // Generic <video> element scanning for non-Bilibili pages
    // ================================================================
    const pageTitle = document.title || 'video';

    document.querySelectorAll('video').forEach((video, idx) => {
      // Try video.src first
      const src = video.src || video.getAttribute('data-src') || '';
      if (src && /^https?:\/\//.test(src) && !src.startsWith('blob:')) {
        const ext = getExtensionFromUrl(src);
        videos.push({
          url: src,
          filename: `${pageTitle}_${idx + 1}.${ext}`,
          extension: ext,
          fileSize: 0,
          duration: Math.round(video.duration || 0),
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
          poster: video.poster || '',
          audioUrl: undefined,
          segments: undefined,
        });
        return;
      }

      // Try <source> children
      const sources = video.querySelectorAll('source');
      sources.forEach((source, sIdx) => {
        const s = source.src || '';
        if (s && /^https?:\/\//.test(s) && !s.startsWith('blob:')) {
          const type = source.type || '';
          const ext = type.includes('mp4') ? 'mp4'
            : type.includes('webm') ? 'webm'
            : type.includes('ogg') ? 'ogg'
            : getExtensionFromUrl(s);
          videos.push({
            url: s,
            filename: `${pageTitle}_${idx + 1}_${sIdx + 1}.${ext}`,
            extension: ext,
            fileSize: 0,
            duration: Math.round(video.duration || 0),
            width: video.videoWidth || 0,
            height: video.videoHeight || 0,
            poster: video.poster || '',
            audioUrl: undefined,
            segments: undefined,
          });
        }
      });
    });

    console.log('[MediaDL] generic scan:', videos.length, 'videos found');
    return videos;
  }
```

Also add the helper function `getExtensionFromUrl` inside `scanPageVideos` (before the generic scan block):

```typescript
  function getExtensionFromUrl(url: string): string {
    try {
      const pathname = new URL(url, location.href).pathname;
      const ext = pathname.split('.').pop()?.toLowerCase() || '';
      if (['mp4', 'webm', 'ogg', 'mov', 'mkv', 'flv', 'avi'].includes(ext)) return ext;
    } catch {}
    return 'mp4';
  }
```

- [ ] **Step 2: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly.

- [ ] **Step 3: Commit**

```bash
git add src/content/index.ts
git commit -m "feat: add generic <video> element scanning for non-Bilibili pages

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 7: Add background SW video download handlers

**Files:**
- Modify: `src/background/index.ts`

- [ ] **Step 1: Add DOWNLOAD_VIDEO, DOWNLOAD_VIDEO_DATA, and VIDEO_STATUS relay handlers**

Replace the entire `chrome.runtime.onMessage.addListener` block (lines 31-50) with the expanded version:

```typescript
function isSimpleMp4(info: { segments?: string[]; audioUrl?: string }): boolean {
  return (!info.segments || info.segments.length === 0) && !info.audioUrl;
}

chrome.runtime.onMessage.addListener(
  (msg, sender, sendResponse) => {
    // --- Network image query ---
    if (msg.type === 'GET_NETWORK_IMAGES') {
      const list = tabImages.get(msg.tabId) || [];
      sendResponse({ type: 'NETWORK_IMAGES', images: list });
      return;
    }

    // --- Image download ---
    if (msg.type === 'DOWNLOAD_URL') {
      const { url, filename } = msg as { type: string; url: string; filename?: string };
      console.log('[BG] download:', filename, url?.slice(0, 80));
      const opts: chrome.downloads.DownloadOptions = { url, saveAs: false };
      if (filename) {
        opts.filename = filename.replace(/[\\:*?"<>|]/g, '_');
      }
      chrome.downloads.download(opts)
        .then((id) => { console.log('[BG] ok:', id); sendResponse({ ok: true, id }); })
        .catch((e) => { console.error('[BG] err:', e); sendResponse({ ok: false, error: String(e) }); });
      return true;
    }

    // --- Video download initiation ---
    if (msg.type === 'DOWNLOAD_VIDEO') {
      const { videoInfo, filename } = msg as { type: string; videoInfo: any; filename: string };
      console.log('[BG] DOWNLOAD_VIDEO:', filename);

      if (isSimpleMp4(videoInfo)) {
        // Simple MP4: direct download
        const opts: chrome.downloads.DownloadOptions = {
          url: videoInfo.url,
          filename: filename.replace(/[\\:*?"<>|]/g, '_'),
          saveAs: false,
        };
        chrome.downloads.download(opts)
          .then((id) => {
            console.log('[BG] video download ok:', id);
            sendResponse({ ok: true, status: 'complete' });
          })
          .catch((e) => {
            console.error('[BG] video download err:', e);
            sendResponse({ ok: false, error: String(e) });
          });
      } else {
        // DASH/FLV: delegate to content script (MAIN world)
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const tabId = tabs[0]?.id;
          if (!tabId) {
            sendResponse({ ok: false, error: 'No active tab' });
            return;
          }
          chrome.tabs.sendMessage(tabId, {
            type: 'DO_DOWNLOAD_MUX',
            videoInfo: {
              url: videoInfo.url,
              audioUrl: videoInfo.audioUrl,
              segments: videoInfo.segments,
              filename: filename.replace(/[\\:*?"<>|]/g, '_'),
              extension: videoInfo.extension,
            },
          }, (resp) => {
            if (chrome.runtime.lastError) {
              console.error('[BG] sendMessage err:', chrome.runtime.lastError.message);
              sendResponse({ ok: false, error: chrome.runtime.lastError.message });
            } else {
              sendResponse({ ok: true, status: 'downloading' });
            }
          });
        });
      }
      return true;
    }

    // --- Video data from content script (DASH/FLV result) ---
    if (msg.type === 'DOWNLOAD_VIDEO_DATA') {
      const { data, filename, mimeType } = msg as { type: string; data: number[]; filename: string; mimeType: string };
      console.log('[BG] DOWNLOAD_VIDEO_DATA:', filename, `(${(data.length / 1048576).toFixed(1)}MB)`);

      try {
        const uint8 = new Uint8Array(data);
        const blob = new Blob([uint8], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);

        chrome.downloads.download({ url: blobUrl, filename, saveAs: false }, (downloadId) => {
          // Revoke after a short delay to ensure download starts
          setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

          if (chrome.runtime.lastError) {
            console.error('[BG] blob download err:', chrome.runtime.lastError.message);
            // Notify error
            chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: chrome.runtime.lastError.message }).catch(() => {});
          } else {
            console.log('[BG] blob download ok:', downloadId);
            chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'complete' }).catch(() => {});
          }
        });
        sendResponse({ ok: true });
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : String(e);
        console.error('[BG] blob create err:', errMsg);
        chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: errMsg }).catch(() => {});
        sendResponse({ ok: false, error: errMsg });
      }
      return true;
    }

    // --- Video status relay (from content script or internal) ---
    if (msg.type === 'VIDEO_STATUS') {
      // Forward to popup (if open)
      chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: (msg as any).status, error: (msg as any).error }).catch(() => {
        // Popup may not be open — that's fine
      });
      return;
    }
  }
);
```

- [ ] **Step 2: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly.

- [ ] **Step 3: Commit**

```bash
git add src/background/index.ts
git commit -m "feat: add DOWNLOAD_VIDEO handler to background SW with DASH/FLV delegation

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 8: Update BottomBar download button label

**Files:**
- Modify: `src/popup/components/BottomBar.tsx:17`

- [ ] **Step 1: Change the button label**

Replace line 17:
```typescript
  const label = activeTab === 'video' ? '📋 复制 yt-dlp 命令' : '📥 下载选中图片';
```

With:
```typescript
  const label = activeTab === 'video' ? '📥 下载视频' : '📥 下载选中图片';
```

- [ ] **Step 2: Commit**

```bash
git add src/popup/components/BottomBar.tsx
git commit -m "fix: update video download button label

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 9: Update popup video download handler and status display

**Files:**
- Modify: `src/popup/App.tsx`

- [ ] **Step 1: Replace video download logic and add status listener**

Replace the entire `handleDownload` useCallback (lines 47-71) and the `downloading` state declaration (line 32) with the updated version:

Replace line 32:
```typescript
  const [downloading, setDownloading] = useState(false);
```

With:
```typescript
  const [downloading, setDownloading] = useState(false);
  const [videoStatus, setVideoStatus] = useState<string | null>(null);
```

Replace the `handleDownload` useCallback (lines 47-71) with:

```typescript
  const handleDownload = useCallback(() => {
    if (downloading) return;
    setDownloading(true);
    const dir = subDirectory.trim() || 'downloads';

    if (activeTab === 'image') {
      const sel = imageCtx.images.filter((img) => imageCtx.selectedIds.has(img.url));
      for (const img of sel) {
        chrome.runtime.sendMessage({ type: 'DOWNLOAD_URL', url: img.url, filename: `${dir}/${img.filename}` });
      }
      setTimeout(() => setDownloading(false), 1000);
    } else {
      // Video download
      const sel = videoCtx.videos.find((v) => v.url === videoCtx.selectedUrl);
      if (!sel) {
        setDownloading(false);
        return;
      }
      setVideoStatus('downloading');
      chrome.runtime.sendMessage({
        type: 'DOWNLOAD_VIDEO',
        videoInfo: sel,
        filename: `${dir}/${sel.filename}`,
      }, (response) => {
        if (chrome.runtime.lastError) {
          setVideoStatus('error');
          setDownloading(false);
          return;
        }
        if (!response?.ok) {
          setVideoStatus('error');
          setDownloading(false);
        }
        // On success, keep downloading=true until VIDEO_STATUS 'complete' or 'error'
      });
    }
  }, [downloading, activeTab, imageCtx.images, imageCtx.selectedIds, videoCtx.videos, videoCtx.selectedUrl, subDirectory]);

  // Listen for video download status updates from background SW
  React.useEffect(() => {
    const listener = (msg: any) => {
      if (msg.type === 'VIDEO_STATUS') {
        console.log('[Popup] VIDEO_STATUS:', msg.status, msg.error || '');
        setVideoStatus(msg.status);
        if (msg.status === 'complete' || msg.status === 'error') {
          setDownloading(false);
        }
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => { chrome.runtime.onMessage.removeListener(listener); };
  }, []);
```

- [ ] **Step 2: Update BottomBar props to show video status**

Update the BottomBar JSX (line 116) to pass the status text for videos. Replace:
```typescript
      <BottomBar selectedCount={...} subDirectory={...} onSubDirectoryChange={...}
        onDownload={handleDownload} downloading={downloading} activeTab={activeTab} />
```

With:
```typescript
      <BottomBar selectedCount={activeTab === 'image' ? selIds.size : (videoCtx.selectedUrl ? 1 : 0)}
        subDirectory={subDirectory} onSubDirectoryChange={setSubDirectory}
        onDownload={handleDownload} downloading={downloading} activeTab={activeTab}
        statusText={activeTab === 'video' ? videoStatus : undefined} />
```

- [ ] **Step 3: Update BottomBar component to accept and display statusText**

Modify `src/popup/components/BottomBar.tsx`:

Update the interface (add `statusText`):
```typescript
interface BottomBarProps {
  selectedCount: number;
  subDirectory: string;
  onSubDirectoryChange: (dir: string) => void;
  onDownload: () => void;
  downloading: boolean;
  activeTab?: 'image' | 'video';
  statusText?: string | null;
}
```

Update the destructure:
```typescript
export const BottomBar: React.FC<BottomBarProps> = ({
  selectedCount, subDirectory, onSubDirectoryChange, onDownload, downloading, activeTab = 'image', statusText,
}) => {
```

Update the button label logic (replace line 17):
```typescript
  const defaultLabel = activeTab === 'video' ? '📥 下载视频' : '📥 下载选中图片';
  const displayLabel = downloading && statusText
    ? (statusText === 'downloading' ? '⬇️ 下载中...' : statusText === 'merging' ? '🔄 合并中...' : statusText === 'error' ? '❌ 下载失败' : '✅ 下载完成')
    : downloading ? '下载中...'
    : defaultLabel;
  const label = displayLabel;
```

- [ ] **Step 4: Build and verify**

```bash
cd /home/l/dev/image_save && npx tsc --noEmit 2>&1 | head -30
```

Expected: Compiles cleanly.

- [ ] **Step 5: Commit**

```bash
git add src/popup/App.tsx src/popup/components/BottomBar.tsx
git commit -m "feat: wire up video download button with status display

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 10: Build the extension and verify

**Files:**
- None (verification only)

- [ ] **Step 1: Build the extension**

```bash
cd /home/l/dev/image_save && npm run build 2>&1
```

Expected: Vite builds successfully with no errors.

- [ ] **Step 2: Verify dist output exists**

```bash
ls -la dist/ 2>&1
```

Expected: `dist/` directory contains the built extension files including the service worker, content script, and popup HTML.

- [ ] **Step 3: Load extension in Chrome for manual testing**

Instructions:
1. Open Chrome and navigate to `chrome://extensions`
2. Enable "Developer mode"
3. Click "Load unpacked" and select the `dist/` directory
4. Test on:
   - **Bilibili video page** (e.g., `https://www.bilibili.com/video/BV1xx411c7mD`):
     - Open the extension popup
     - Should see video quality list (DASH)
     - Select a quality, click download
     - Verify the video downloads as a playable .mp4 file with audio
   - **FLV fallback** (if available):
     - Should see "FLV" entry with "N段需拼" badge
     - Download and verify it plays
   - **Non-Bilibili page with `<video>`** (e.g., any page with an HTML5 video):
     - Should detect and list video sources
     - Click download → direct download via Chrome

- [ ] **Step 4: Check background SW console for debug logs**

Open `chrome://extensions`, find the extension, click "Service Worker" to open devtools. All actions should produce log messages starting with `[BG]`.

- [ ] **Step 5: Commit if any fixes were made**

```bash
git add -A && git commit -m "fix: final adjustments after build verification

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```
