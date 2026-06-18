import type { ImageInfo, NetworkImagesResponse, VideoInfo } from './types';

// ================================================================
// Injected scanner — runs in the page context via executeScript
// ================================================================
function scanPage(): ImageInfo[] {
  if (/bilibili\.com/i.test(location.hostname)) return [];

  const seen = new Set<string>();
  const images: ImageInfo[] = [];

  function resolveUrl(url: string, base: string): string {
    try { return new URL(url, base).href; } catch { return ''; }
  }

  function getExtension(url: string): string {
    try {
      const p = new URL(url, 'http://x').pathname;
      const ext = p.split('.').pop()?.toLowerCase() || '';
      const v = ['jpg','jpeg','png','gif','webp','svg','bmp','ico','avif'];
      return v.includes(ext) ? ext : 'jpg';
    } catch { return 'jpg'; }
  }

  function getFilename(url: string): string {
    try {
      const parts = new URL(url, 'http://x').pathname.split('/');
      return parts[parts.length - 1] || 'image';
    } catch { return 'image'; }
  }

  function isImageUrl(url: string): boolean {
    return /\.(jpg|jpeg|png|gif|webp|svg|bmp|ico|avif)(\?|#|@|!|$)/i.test(url)
      || /\/img\//.test(url)
      || /\/image(s)?\//.test(url);
  }

  /** Strip CDN processing markers to derive the original source URL */
  function deriveSourceUrl(url: string): string {
    let u = url;

    // Bilibili / CDN: xxx.jpg@264w_264h_1e_1c.avif → xxx.jpg
    // Everything before @ is the source URL with original extension
    const atIdx = u.indexOf('@');
    if (atIdx > 0) {
      const after = u.substring(atIdx + 1);
      // @ followed by numbers+letters typically is CDN processing
      if (/^\d+w/.test(after) || /\.\w+/.test(after)) {
        u = u.substring(0, atIdx);
      }
    }

    // Weibo/Sina: xxx.jpg!small, xxx.jpg!200x200
    u = u.replace(/!(small|thumb|medium|square|large|mw\d+|\d+x\d+)/i, '');

    // Aliyun OSS: xxx.jpg?x-oss-process=image/resize,w_400
    u = u.replace(/\?x-oss-process=image\/[^&]+/, '');
    // Aliyun OSS style: xxx.jpg?x-oss-process=style/xxx
    u = u.replace(/\?x-oss-process=style\/[^&]+/, '');

    // Tencent COS: xxx.jpg?imageView2/1/w/400/h/300
    u = u.replace(/\?imageView2\/[^&]+/, '');
    // Tencent COS: xxx.jpg?imageMogr2/format/webp
    u = u.replace(/\?imageMogr2\/[^&]+/, '');

    // Generic CDN resize query params
    try {
      const pu = new URL(u);
      const remove = ['w','width','h','height','q','quality','s','size','resize','fit','crop','dpr','format','fm'];
      let changed = false;
      for (const p of remove) {
        if (pu.searchParams.has(p)) { pu.searchParams.delete(p); changed = true; }
      }
      if (changed && pu.searchParams.size === 0) u = u.split('?')[0];
      else if (changed) u = pu.href;
    } catch {}

    // Size suffix: xxx_400x300.jpg → xxx.jpg
    u = u.replace(/[_-]\d+x\d+(?=\.\w+($|\?|!|@))/i, '');

    return u;
  }

  function addImage(url: string, w: number, h: number, src: ImageInfo['sourceType']): void {
    const abs = resolveUrl(url, document.baseURI);
    if (!abs || abs.startsWith('data:') || seen.has(abs)) return;
    if (!isImageUrl(abs)) return;
    seen.add(abs);
    images.push({
      url: abs, width: w, height: h,
      extension: getExtension(abs), filename: getFilename(abs),
      sourceType: src, fileSize: 0,
    });
  }

  const base = document.baseURI;

  // Phase 1: <img> + ancestor walk
  document.querySelectorAll('img').forEach((img) => {
    const srcsetUrls: string[] = [];
    (img.getAttribute('srcset') || '').split(',').forEach((s) => {
      const u = s.trim().split(/\s+/)[0];
      if (u) srcsetUrls.push(resolveUrl(u, base));
    });

    const candidates: string[] = [];
    const raw = img.src || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || '';
    if (raw && !raw.startsWith('data:')) candidates.push(raw);
    srcsetUrls.forEach((u) => candidates.push(u));

    // data-* on img
    for (let i = 0; i < img.attributes.length; i++) {
      const nm = img.attributes[i].name;
      const vl = img.attributes[i].value;
      if (nm.startsWith('data-') && vl && /^https?:\/\//.test(vl) && isImageUrl(vl)) {
        candidates.push(vl);
      }
    }

    // Walk up ancestors (5 levels)
    let el: Element | null = img.parentElement;
    for (let lv = 0; lv < 5 && el; lv++) {
      if (el.tagName === 'A') {
        const href = el.getAttribute('href') || '';
        if (/\.(jpg|jpeg|png|gif|webp|bmp)(\?|#|$)/i.test(href)) candidates.push(href);
      }
      for (let i = 0; i < el.attributes.length; i++) {
        const nm = el.attributes[i].name;
        const vl = el.attributes[i].value;
        if (nm.startsWith('data-') && vl && isImageUrl(vl)) candidates.push(vl);
      }
      el = el.parentElement;
    }

    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    candidates.forEach((c) => {
      const abs = resolveUrl(c, base);
      if (abs) {
        addImage(abs, w, h, 'img');
        // Also add the derived source URL (strip CDN processing)
        const derived = deriveSourceUrl(abs);
        if (derived && derived !== abs) {
          addImage(derived, 0, 0, 'derived');
        }
      }
    });
  });

  // Phase 2: Global data-* scan on ALL elements
  document.querySelectorAll('*').forEach((el) => {
    for (let i = 0; i < el.attributes.length; i++) {
      const nm = el.attributes[i].name;
      const vl = el.attributes[i].value;
      if (nm.startsWith('data-') && vl && isImageUrl(vl)) {
        addImage(vl, 0, 0, 'lazy');
      }
    }
  });

  // Phase 3: <picture> sources
  document.querySelectorAll('picture source').forEach((src) => {
    (src.getAttribute('srcset') || '').split(',').forEach((s) => {
      const u = s.trim().split(/\s+/)[0];
      if (u) addImage(u, 0, 0, 'picture');
    });
  });

  // Phase 4: inline style backgrounds only
  // (getComputedStyle on all elements causes forced reflow per element → crash)
  document.querySelectorAll('[style]').forEach((el) => {
    const bg = (el as HTMLElement).style.backgroundImage;
    if (!bg || bg === 'none') return;
    const m = bg.match(/url\(["']?([^"')]+)["']?\)/g);
    if (!m) return;
    m.forEach((match) => {
      const inner = match.match(/url\(["']?([^"')]+)["']?\)/);
      if (inner) addImage(inner[1], 0, 0, 'background');
    });
  });

  // Phase 5: Meta tags
  document.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"]').forEach((meta) => {
    const c = meta.getAttribute('content');
    if (c) addImage(c, 0, 0, 'img');
  });

  // Phase 6: Script JSON — extract image URLs
  const urlRx = /https?:\/\/[^"'\s<>]+\.(jpg|jpeg|png|gif|webp|svg|bmp)[^"'\s<>]*/gi;
  document.querySelectorAll('script').forEach((s) => {
    const t = s.textContent || '';
    if (t.length > 200000) return;
    const matches = t.match(urlRx);
    if (matches) matches.forEach((u) => addImage(u, 0, 0, 'lazy'));
  });

  // Phase 7: Performance API
  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (const e of entries) {
      if (isImageUrl(e.name) && !e.name.startsWith('data:')) addImage(e.name, 0, 0, 'img');
    }
  } catch (_) {}

  return images;
}

// ================================================================
// Popup-side functions
// ================================================================

/** Inject scanner into the active tab and return results */
export function requestImageScan(): Promise<ImageInfo[]> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId) { reject(new Error('No active tab found')); return; }
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          func: scanPage,
        });
        resolve(results[0]?.result ?? []);
      } catch (e) {
        reject(new Error('无法扫描此页面，请刷新后重试'));
      }
    });
  });
}

/** Query background service worker for network-captured images */
export function fetchNetworkImages(tabId: number): Promise<ImageInfo[]> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: 'GET_NETWORK_IMAGES', tabId },
      (response: NetworkImagesResponse) => {
        if (chrome.runtime.lastError || !response) { resolve([]); return; }
        resolve((response.images || []).map((entry) => ({
          url: entry.url,
          width: 0, height: 0,
          extension: (() => {
            try {
              const p = new URL(entry.url, 'http://x').pathname;
              const ext = p.split('.').pop()?.toLowerCase() || '';
              return ['jpg','jpeg','png','gif','webp','svg','bmp','ico'].includes(ext) ? ext : 'jpg';
            } catch { return 'jpg'; }
          })(),
          filename: (() => {
            try {
              const parts = new URL(entry.url, 'http://x').pathname.split('/');
              return parts[parts.length - 1] || 'image';
            } catch { return 'image'; }
          })(),
          sourceType: 'network' as const,
          fileSize: entry.size,
        })));
      }
    );
  });
}

// ================================================================
// Video scanner — Bilibili only, runs in MAIN world
// ================================================================

function scanPageVideos(): VideoInfo[] {
  const videos: VideoInfo[] = [];
  if (!/bilibili\.com/i.test(location.hostname)) return videos;

  const win = window as any;
  // Read playurl data intercepted by content script (or from __playinfo__)
  const pi = win.__mediaDownloaderPlayinfo || win.__playinfo__;
  if (!pi || !pi.data) return videos;

  const inner = pi.data;
  const dash = inner.dash;
  const durl = inner.durl;
  // Try multiple sources for title
  let title = inner.title || '';
  const dur = Math.round((inner.timelength || 0) / 1000);

  if (!title) {
    const m = document.querySelector('meta[property="og:title"]');
    title = m ? (m.getAttribute('content') || '').trim().replace(/[\/\\:*?"<>|]/g, '_') : 'bilibili_video';
  }

  const m2 = document.querySelector('meta[property="og:image"]');
  const poster = m2 ? m2.getAttribute('content') || '' : '';

  // FLV (durl) — single complete file, prefer this
  if (durl && durl.length) {
    for (const f of durl) {
      // FIX: filter empty urls
      const u = f.url || '';
      if (!u) continue;
      // FIX: check for quality property
      const q = f.quality || f.id || '';
      const size = f.size || f.filesize || 0;
      videos.push({
        url: u, filename: `${title} [${q}].flv`, extension: 'flv',
        fileSize: size || 0, duration: dur, width: 0, height: 0, poster,
      });
    }
    return videos;
  }

  // DASH — pair video tracks with best audio
  if (dash) {
    const dv = dash.video || [];
    const da = dash.audio || [];
    // FIX: sort video tracks properly based on available property
    dv.sort((a: any, b: any) => (b.id || b.bandwidth || 0) - (a.id || a.bandwidth || 0));
    // Best audio: prefer 30280 (128k AAC) then highest bandwidth
    const bestAudio = da.find((a: any) => a.id === 30280) || da.reduce((best: any, cur: any) =>
      (cur.bandwidth || 0) > (best?.bandwidth || 0) ? cur : best, da[0]);

    const audioUrl = bestAudio ? bestAudio.baseUrl || '' : '';

    for (const vt of dv) {
      const vUrl = vt.baseUrl || '';
      if (!vUrl) continue;
      const codec = (vt.codecs || '').includes('av1') ? 'AV1' : (vt.codecs || '').includes('avc') ? 'H.264' : '';
      const q = vt.id || '';
      const h = vt.height || 0;
      const fps = vt.frameRate || '';
      const label = [codec, q + 'p', fps ? fps + 'fps' : ''].filter(Boolean).join(' ');
      const vBr = vt.bandwidth || 0;
      const aBr = bestAudio?.bandwidth || 0;
      videos.push({
        url: vUrl, audioUrl: audioUrl || undefined,
        filename: `${title} [${label}].m4s`,
        extension: 'm4s', fileSize: Math.round((vBr + aBr) * (dur || 1) / 8),
        duration: dur, width: vt.width || 0, height: h, poster,
      });
    }
  }
  return videos;
}

/** Inject video scanner into the active tab (MAIN world needed for __mediaDownloaderPlayinfo) */
export function requestVideoScan(): Promise<VideoInfo[]> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId) { reject(new Error('No active tab')); return; }
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId }, func: scanPageVideos, world: 'MAIN',
        });
        resolve(results[0]?.result ?? []);
      } catch { resolve([]); }
    });
  });
}
