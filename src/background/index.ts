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

// --- Handle popup queries ---
chrome.runtime.onMessage.addListener(
  (msg, _sender, sendResponse) => {
    if (msg.type === 'GET_NETWORK_IMAGES') {
      const list = tabImages.get(msg.tabId) || [];
      sendResponse({ type: 'NETWORK_IMAGES', images: list });
      return;
    }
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
  }
);

// --- Cleanup on tab close ---
chrome.tabs.onRemoved.addListener((tabId) => {
  tabImages.delete(tabId);
});
