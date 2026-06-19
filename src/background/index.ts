import type { BgMessage, NetworkImagesResponse } from '../shared/types';

// Store captured image URLs per tab: Map<tabId, {url, size}[]>
const tabImages = new Map<number, { url: string; size: number }[]>();
const MAX_PER_TAB = 600;

function getContentLength(headers?: chrome.webRequest.HttpHeader[]): number {
  if (!headers) return 0;
  const h = headers.find((x) => x.name?.toLowerCase() === 'content-length');
  return h?.value ? parseInt(h.value, 10) : 0;
}

// --- Listen for all image requests ---
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const size = getContentLength(details.responseHeaders);

    let list = tabImages.get(details.tabId) || [];
    // Avoid duplicate URLs — replace old entry
    list = list.filter((x) => x.url !== details.url);
    list.push({ url: details.url, size });
    if (list.length > MAX_PER_TAB) list = list.slice(-MAX_PER_TAB);
    tabImages.set(details.tabId, list);
  },
  { urls: ['<all_urls>'], types: ['image'] },
  ['responseHeaders']
);

// --- Helpers ---
function isSimpleMp4(info: { segments?: string[]; audioUrl?: string }): boolean {
  return (!info.segments || info.segments.length === 0) && !info.audioUrl;
}

/**
 * ISOLATED world fallback: downloads video+audio as two separate playable files.
 * Self-contained — no external imports needed for serialization.
 */
function fallbackDownloadDash(videoInfo: {
  url: string; audioUrl: string; filename: string; extension: string;
}, referer: string): void {
  const S = chrome.runtime.sendMessage.bind(chrome.runtime);
  const baseFn = videoInfo.filename.replace(/\.mp4$/i, '');
  const ctrl = new AbortController();

  S({ type: 'VIDEO_STATUS', status: 'downloading' });

  (async () => {
    try {
      const t = setTimeout(() => ctrl.abort(), 60000);
      const vr = await fetch(videoInfo.url, { signal: ctrl.signal, headers: { Referer: referer } });
      clearTimeout(t);
      if (!vr.ok) throw new Error('Video fetch: HTTP ' + vr.status);
      const vBlob = new Blob([await vr.arrayBuffer()], { type: 'video/mp4' });
      const vUrl = URL.createObjectURL(vBlob);
      S({ type: 'VIDEO_BLOB_URL', blobUrl: vUrl, filename: baseFn + ' [video].mp4' });
      setTimeout(() => URL.revokeObjectURL(vUrl), 120000);

      const t2 = setTimeout(() => ctrl.abort(), 60000);
      const ar = await fetch(videoInfo.audioUrl, { signal: ctrl.signal, headers: { Referer: referer } });
      clearTimeout(t2);
      if (!ar.ok) throw new Error('Audio fetch: HTTP ' + ar.status);
      const aBlob = new Blob([await ar.arrayBuffer()], { type: 'audio/mp4' });
      const aUrl = URL.createObjectURL(aBlob);
      S({ type: 'VIDEO_BLOB_URL', blobUrl: aUrl, filename: baseFn + ' [audio].m4a' });
      setTimeout(() => URL.revokeObjectURL(aUrl), 120000);

      S({ type: 'VIDEO_STATUS', status: 'complete' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      S({ type: 'VIDEO_STATUS', status: 'error', error: msg });
    }
  })();
}


// --- Handle popup queries ---
chrome.runtime.onMessage.addListener(
  (msg, _sender, sendResponse) => {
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
        console.log('[BG] DOWNLOAD_VIDEO simple MP4:', videoInfo.url?.slice(0, 100), '→', filename);
        const opts: chrome.downloads.DownloadOptions = {
          url: videoInfo.url,
          filename: filename.replace(/[\\:*?"<>|]/g, '_'),
          saveAs: false,
        };
        chrome.downloads.download(opts)
          .then((id) => {
            console.log('[BG] video download ok:', id);
            sendResponse({ ok: true, status: 'complete' });
            chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'complete' }).catch(() => {});
          })
          .catch((e) => {
            console.error('[BG] video download err:', e);
            sendResponse({ ok: false, error: String(e) });
            chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: String(e) }).catch(() => {});
          });
      } else {
        console.log('[BG] DOWNLOAD_VIDEO DASH/FLV, delegating to content script...');
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const tabId = tabs[0]?.id;
          console.log('[BG] active tabId:', tabId, 'url:', tabs[0]?.url?.slice(0, 80));
          if (!tabId) {
            console.error('[BG] no active tab!');
            sendResponse({ ok: false, error: 'No active tab' });
            chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: 'No active tab' }).catch(() => {});
            return;
          }

          const payload = {
            type: 'DO_DOWNLOAD_MUX',
            videoInfo: {
              url: videoInfo.url,
              audioUrl: videoInfo.audioUrl,
              segments: videoInfo.segments,
              filename: filename.replace(/[\\:*?"<>|]/g, '_'),
              extension: videoInfo.extension,
            },
          };

          // Try message-based approach first (content script already running)
          console.log('[BG] trying sendMessage to tab', tabId);
          chrome.tabs.sendMessage(tabId, payload, (resp) => {
            if (chrome.runtime.lastError) {
              console.warn('[BG] sendMessage failed, falling back to separate downloads:', chrome.runtime.lastError.message);
              chrome.scripting.executeScript({
                target: { tabId },
                func: fallbackDownloadDash,
                args: [{
                  url: videoInfo.url,
                  audioUrl: videoInfo.audioUrl,
                  filename: filename.replace(/[\\:*?"<>|]/g, '_'),
                  extension: videoInfo.extension,
                }, tabs[0]?.url || 'https://www.bilibili.com'],
                world: 'ISOLATED',
              }).then(() => {
                console.log('[BG] fallback injected');
                sendResponse({ ok: true, status: 'downloading' });
              }).catch((injErr: Error) => {
                console.error('[BG] fallback injection failed:', injErr.message);
                sendResponse({ ok: false, error: injErr.message });
                chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: injErr.message }).catch(() => {});
              });
            } else {
              console.log('[BG] DO_DOWNLOAD_MUX delivered, resp:', resp);
              sendResponse({ ok: true, status: 'downloading' });
            }
          });
        });
      }
      return true;
    }

    // --- Blob URL from injected/content script (DASH/FLV result) ---
    if (msg.type === 'VIDEO_BLOB_URL') {
      const { blobUrl, filename } = msg as { type: string; blobUrl: string; filename: string };
      console.log('[BG] VIDEO_BLOB_URL:', filename);
      chrome.downloads.download({
        url: blobUrl,
        filename: filename.replace(/[\\:*?"<>|]/g, '_'),
        saveAs: false,
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          console.error('[BG] blob download err:', chrome.runtime.lastError.message);
          chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: chrome.runtime.lastError.message }).catch(() => {});
        } else {
          console.log('[BG] blob download ok:', downloadId);
          chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'complete' }).catch(() => {});
        }
      });
      sendResponse({ ok: true });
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
          setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

          if (chrome.runtime.lastError) {
            console.error('[BG] blob download err:', chrome.runtime.lastError.message);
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
      chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: (msg as any).status, error: (msg as any).error }).catch(() => {});
      return;
    }
  }
);

// --- Cleanup on tab close ---
chrome.tabs.onRemoved.addListener((tabId) => {
  tabImages.delete(tabId);
});
