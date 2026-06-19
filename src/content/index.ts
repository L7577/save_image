/**
 * Content script — runs in MAIN world (see manifest.json: world: "MAIN").
 * Directly patches window.fetch to intercept Bilibili playurl API response.
 * No DOM injection needed — avoids CSP restrictions entirely.
 */
import { muxDash } from '../shared/muxer';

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

    // DASH: fetch video+audio then mux via mp4box.js
    // Set Referer for B站 CDN (needed in ISOLATED world; harmless in MAIN world)
    const ref = document.URL || 'https://www.bilibili.com';
    console.log('[MediaDL] fetching video m4s:', videoUrl.slice(0,80));
    const videoResp = await fetch(videoUrl, { headers: { Referer: ref } });
    if (!videoResp.ok) throw new Error(`Video fetch: HTTP ${videoResp.status}`);
    const vBuf = await videoResp.arrayBuffer();
    console.log('[MediaDL] video fetched:', (vBuf.byteLength / 1048576).toFixed(1), 'MB');

    console.log('[MediaDL] fetching audio m4s:', audioUrl.slice(0,80));
    const audioResp = await fetch(audioUrl, { headers: { Referer: ref } });
    if (!audioResp.ok) throw new Error(`Audio fetch: HTTP ${audioResp.status}`);
    const aBuf = await audioResp.arrayBuffer();
    console.log('[MediaDL] audio fetched:', (aBuf.byteLength / 1048576).toFixed(1), 'MB');

    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'merging' });
    console.log('[MediaDL] muxing with mp4box...');

    const result = muxDash(vBuf, aBuf);

    console.log('[MediaDL] mux done:', (result.byteLength / 1048576).toFixed(1), 'MB');
    const blob = new Blob([result], { type: 'video/mp4' });
    const blobUrl = URL.createObjectURL(blob);
    chrome.runtime.sendMessage({ type: 'VIDEO_BLOB_URL', blobUrl, filename: videoInfo.filename });
    setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'complete' });
    console.log('[MediaDL] DASH complete:', videoInfo.filename);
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
