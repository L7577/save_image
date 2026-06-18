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
