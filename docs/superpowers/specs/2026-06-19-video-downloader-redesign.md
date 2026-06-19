# Video Downloader Redesign

**Date:** 2026-06-19
**Branch:** feat/video-downloader
**Status:** draft

## Goal

Fix video downloading in the browser extension. Currently video downloads are broken — the extension copies a `yt-dlp` command to the clipboard instead of actually downloading. Replace this with a working download pipeline that handles:

1. **DASH** (Bilibili high-quality): separate video `.m4s` + audio `.m4s` → mux → single `.mp4`
2. **FLV segments** (Bilibili low-quality): multiple `.flv` segments → concat → single `.flv`
3. **Simple MP4** (generic `<video>` tags): direct `chrome.downloads.download(url)`

## Non-Goals

- Real-time progress bar (deferred to future iteration)
- Changing image download logic (untouched)
- Supporting sites other than Bilibili that use DASH/FLV (deferred)
- Offscreen Document pipeline for streaming mux (Approach 2, deferred)

## Architecture

### Download paths

```
Popup (App.tsx)
  │
  │ sendMessage({ type: 'DOWNLOAD_VIDEO', videoInfo, filename })
  │
  ▼
Background SW (background/index.ts)
  │
  ├─ Simple MP4 (no segments, no audioUrl)
  │   → chrome.downloads.download({ url, filename })
  │
  └─ DASH / FLV (needs processing, Bilibili only)
      → chrome.tabs.sendMessage(tabId, { type: 'DO_DOWNLOAD_MUX', videoInfo })
          │
          │  Content script (already runs MAIN world on bilibili.com)
          │  receives message via chrome.runtime.onMessage
          │
          │  fetch video + audio (DASH) or all segments (FLV)
          │  remux / concat into single ArrayBuffer
          │
          │  ≤64MB → chrome.runtime.sendMessage(ArrayBuffer)
          │  >64MB → MessagePort chunked transfer (1MB chunks)
          │
          ▼
      Background SW:
          Blob ← ArrayBuffer
          chrome.downloads.download({ url: blobUrl, filename })
```

### Data flow

1. User opens popup → video quality list populates (existing logic, unchanged)
2. User selects a quality and clicks Download
3. Popup sends **one** `DOWNLOAD_VIDEO` message to background SW with the full `VideoInfo` and target `filename`
4. Background SW routes based on video type:
   - Simple MP4: calls `chrome.downloads.download()` directly
   - DASH/FLV: sends `DO_DOWNLOAD_MUX` message to the tab's content script (already running in MAIN world on bilibili.com)
5. Content script receives the message, fetches all needed resources (no CORS in MAIN world), remuxes/merges, sends ArrayBuffer back to background SW
6. Background SW creates a Blob from the ArrayBuffer, gets a blob URL, calls `chrome.downloads.download()`
7. Popup shows three-stage status: downloading → merging → complete

### Status feedback

The popup receives status updates via `chrome.runtime.onMessage`:

```
States: 'downloading' | 'merging' | 'complete' | 'error'
```

Background SW relays progress messages from the content script to the popup. The popup displays a simple indicator (no percentage bar).

## Implementation Plan

### File: `src/content/index.ts`

**1. Add `chrome.runtime.onMessage` listener** for `DO_DOWNLOAD_MUX`

The content script already runs at `document_start` in MAIN world on bilibili.com (manifest-declared). Add a message listener to handle download requests from the background SW.

**2. Add `downloadAndMux()` function** (called by the listener above)

- **DASH path:**
  1. Relay status `'downloading'` to SW
  2. `fetch(videoUrl)` → video ArrayBuffer
  3. `fetch(audioUrl)` → audio ArrayBuffer
  4. Relay status `'merging'` to SW
  5. Mux using ISOBMFF box manipulation (no external library — hand-roll ftyp/moov/moof/mdat assembly):
     - Extract init segment from video m4s (ftyp + moov boxes)
     - Concatenate video and audio moof+mdat segments
     - No transcoding, just box-level remuxing
  6. Send result ArrayBuffer to background SW via `chrome.runtime.sendMessage`
- **FLV path:**
  1. `fetch` each segment URL sequentially with 3 retries
  2. Concatenate all ArrayBuffers (FLV binary concatenation is valid)
  3. Send result to background SW

**3. Extend `scanPageVideos()`** — add generic `<video>` element scanning for non-Bilibili pages

```typescript
// After existing bilibili check, add:
if (!isBilibili) {
  document.querySelectorAll('video').forEach(v => {
    // v.src or v.querySelector('source[type*="mp4"]')
    // return simple VideoInfo with url, no segments, no audioUrl
  });
}
```

### File: `src/background/index.ts`

**4. Add `DOWNLOAD_VIDEO` message handler**

```typescript
if (msg.type === 'DOWNLOAD_VIDEO') {
  const { videoInfo, filename } = msg;
  
  if (isSimpleMp4(videoInfo)) {
    // Direct download
    chrome.downloads.download({ url: videoInfo.url, filename });
    sendResponse({ ok: true, status: 'complete' });
    return false;
  }
  
  // DASH/FLV: send to content script (already running MAIN world on bilibili.com)
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, {
    type: 'DO_DOWNLOAD_MUX',
    videoInfo,
    filename,
  });
  
  sendResponse({ ok: true, status: 'downloading' });
  return true;
}
```

**5. Add ArrayBuffer → download handler**

```typescript
// Listens for DOWNLOAD_VIDEO_DATA from content script
if (msg.type === 'DOWNLOAD_VIDEO_DATA') {
  const blob = new Blob([msg.data], { type: 'video/mp4' });
  const blobUrl = URL.createObjectURL(blob);
  await chrome.downloads.download({ url: blobUrl, filename: msg.filename });
  URL.revokeObjectURL(blobUrl);
  sendResponse({ ok: true, status: 'complete' });
}
```

**6. Relay status updates**

```typescript
if (msg.type === 'VIDEO_STATUS') {
  // Forward to popup
  chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: msg.status });
}
```

### File: `src/popup/App.tsx`

**7. Replace video download handler**

Remove yt-dlp clipboard logic (lines 57-68 of the `else` branch). Replace with:

```typescript
// Video download
const sel = videoCtx.videos.find(v => v.url === videoCtx.selectedUrl);
if (sel) {
  chrome.runtime.sendMessage({
    type: 'DOWNLOAD_VIDEO',
    videoInfo: sel,
    filename: `${dir}/${sel.filename}`,
  }, (response) => {
    if (!response?.ok) setStatus('error');
    else setStatus('downloading');
  });
}
```

**8. Listen for status updates**

```typescript
useEffect(() => {
  const listener = (msg: any) => {
    if (msg.type === 'VIDEO_STATUS') setStatus(msg.status);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}, []);
```

### File: `src/shared/types.ts`

**9. Add message types**

```typescript
export interface DownloadVideoMessage {
  type: 'DOWNLOAD_VIDEO';
  videoInfo: VideoInfo;
  filename: string;
}

export interface DoDownloadMuxMessage {
  type: 'DO_DOWNLOAD_MUX';
  videoInfo: VideoInfo;
  filename: string;
}

export interface VideoDataMessage {
  type: 'DOWNLOAD_VIDEO_DATA';
  data: ArrayBuffer;
  filename: string;
}

export interface VideoStatusMessage {
  type: 'VIDEO_STATUS';
  status: 'downloading' | 'merging' | 'complete' | 'error';
  error?: string;
}
```

## Key Design Decisions

### Why use content script's MAIN world for DASH/FLV?
The manifest-declared content script already runs in MAIN world on bilibili.com. This gives it unrestricted `fetch()` access to Bilibili's CDN domains without CORS issues. Background service workers cannot make cross-origin fetches. The SW delegates the fetch+mux work to the content script via `chrome.tabs.sendMessage`.

### Why ISOBMFF box manipulation instead of mp4box.js?
Avoids external dependency, reduces bundle size, and gives full control over the muxing process. The box structure (ftyp, moov, moof, mdat) is well-documented and the operation needed is assembly, not transcoding.

### Why MessagePort for >64MB?
`chrome.runtime.sendMessage` has a ~64MB payload limit. For larger videos, a MessagePort channel between content script and background SW allows chunked streaming. Implementation: content script creates MessageChannel, sends port to background SW, then streams 1MB chunks through the port.

### Three-stage status (no progress bar)
The operation (fetch + mux + download) typically completes in seconds for most videos. A percentage bar adds complexity with marginal UX benefit at this stage. The three-state indicator suffices for the MVP.

## Error Handling

| Scenario | Behavior |
|---|---|
| DASH fetch fails (video/audio URL expired) | Retry once, then report error |
| FLV segment fetch fails | Retry up to 3 times per segment, 1s interval |
| Muxing fails (malformed m4s) | Fallback: download video-only m4s (no audio) |
| SendMessage exceeds 64MB | Auto-switch to MessagePort chunked transfer |
| Popup closed during download | Download continues in background; notification on completion |
| Page navigated away during processing | Abort and report error |

## Testing Strategy

- **Unit:** ISOBMFF box assembly/parsing functions
- **Integration:** Message passing between popup → SW → content script
- **Manual:** Bilibili video page — DASH quality, FLV quality; non-Bilibili page with `<video>` element
