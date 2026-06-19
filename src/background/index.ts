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
              console.warn('[BG] sendMessage failed, injecting content script file:', chrome.runtime.lastError.message);
              // Inject the content script bundle (with mp4box muxer), then retry
              const csFile = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0];
              if (!csFile) {
                console.error('[BG] could not find content script file in manifest');
                sendResponse({ ok: false, error: 'Content script not found' });
                return;
              }
              chrome.scripting.executeScript({
                target: { tabId },
                files: [csFile],
                world: 'ISOLATED',
              }).then(() => {
                console.log('[BG] content script injected, retrying sendMessage');
                chrome.tabs.sendMessage(tabId, payload, (resp2) => {
                  if (chrome.runtime.lastError) {
                    console.error('[BG] retry also failed:', chrome.runtime.lastError.message);
                    sendResponse({ ok: false, error: chrome.runtime.lastError.message });
                    chrome.runtime.sendMessage({ type: 'VIDEO_STATUS', status: 'error', error: chrome.runtime.lastError.message }).catch(() => {});
                  } else {
                    console.log('[BG] retry sendMessage ok');
                    sendResponse({ ok: true, status: 'downloading' });
                  }
                });
              }).catch((injErr: Error) => {
                console.error('[BG] content script injection failed:', injErr.message);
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
