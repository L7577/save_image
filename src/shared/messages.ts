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
    let abs = resolveUrl(url, document.baseURI);
    if (!abs || abs.startsWith('data:')) return;
    if (!isImageUrl(abs)) return;

    // Derive source URL (strip CDN markers) — use as primary URL
    const derived = deriveSourceUrl(abs);
    if (derived && derived !== abs) abs = derived;

    // Deduplicate: one image = one entry
    if (seen.has(abs)) return;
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

async function scanPageVideos(): Promise<VideoInfo[]> {
  const videos: VideoInfo[] = [];
  const isBilibili = /bilibili\.com/i.test(location.hostname);

  if (!isBilibili) {
    function getExtensionFromUrl(url: string): string {
      try {
        const pathname = new URL(url, location.href).pathname;
        const ext = pathname.split('.').pop()?.toLowerCase() || '';
        if (['mp4', 'webm', 'ogg', 'mov', 'mkv', 'flv', 'avi'].includes(ext)) return ext;
      } catch {}
      return 'mp4';
    }

    function getBaseName(url: string): string {
      try {
        const pathname = new URL(url, location.href).pathname;
        const last = pathname.split('/').pop() || '';
        // Strip extension and query params (already handled by URL), keep only the name part
        const dotIdx = last.lastIndexOf('.');
        if (dotIdx > 0) return last.substring(0, dotIdx);
        return last || 'video';
      } catch { return 'video'; }
    }

    // Use og:title for better naming, fall back to URL basename
    const ogTitle = (document.querySelector('meta[property="og:title"]') as HTMLMetaElement)?.content || '';
    const pageTitle = ogTitle.replace(/[/\\:*?"<>|]/g, '_').trim() || document.title.replace(/[/\\:*?"<>|]/g, '_').trim() || 'video';

    console.log('[MediaDL] generic scan pageTitle:', pageTitle);

    document.querySelectorAll('video').forEach((video, idx) => {
      const src = video.src || video.getAttribute('data-src') || '';
      if (src && /^https?:\/\//.test(src) && !src.startsWith('blob:')) {
        const ext = getExtensionFromUrl(src);
        const baseName = getBaseName(src);
        const fname = pageTitle.length < 50 ? `${pageTitle}_${baseName}.${ext}` : `${baseName}.${ext}`;
        console.log('[MediaDL] generic video found:', fname, src.slice(0, 80));
        videos.push({
          url: src,
          filename: fname,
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

      const sources = video.querySelectorAll('source');
      sources.forEach((source, sIdx) => {
        const s = source.src || '';
        if (s && /^https?:\/\//.test(s) && !s.startsWith('blob:')) {
          const type = source.type || '';
          const ext = type.includes('mp4') ? 'mp4'
            : type.includes('webm') ? 'webm'
            : type.includes('ogg') ? 'ogg'
            : getExtensionFromUrl(s);
          const baseName = getBaseName(s);
          const fname = pageTitle.length < 50 ? `${pageTitle}_${baseName}.${ext}` : `${baseName}.${ext}`;
          console.log('[MediaDL] generic video found (source):', fname, s.slice(0, 80));
          videos.push({
            url: s,
            filename: fname,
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

  const win = window as any;
  const pi = win.__mediaDownloaderPlayinfo || win.__playinfo__;
  console.log('[MediaDL] playinfo:', pi ? `code=${pi.code}` : 'not found');
  if (!pi?.data) return videos;

  const inner = pi.data;
  const result = (inner as any).result || inner;
  const dash = inner.dash || result.dash;
  const durl = inner.durl || result.durl;

  let title = inner.title || '';
  if (!title) {
    const m = document.querySelector('meta[property="og:title"]');
    title = (m?.getAttribute('content') || 'bilibili_video').replace(/[/\\:*?"<>|]/g, '_').trim();
  }
  const dur = Math.round((inner.timelength || result.timelength || 0) / 1000);
  const poster = (document.querySelector('meta[property="og:image"]') as HTMLMetaElement)?.content || '';

  // ================================================================
  // DASH: one COMPLETE file per track (video.m4s + audio.m4a)
  // Show each quality as a paired entry (video+audio)
  // ================================================================
  if (dash) {
    const dv = (dash.video || []) as any[];
    const da = (dash.audio || []) as any[];
    if (dv.length > 0) {
      dv.sort((a: any, b: any) => (b.height || 0) - (a.height || 0));
      const bestAudio = da.find((a: any) => a.id === 30280) || da[0];
      const audUrl: string = bestAudio?.baseUrl || '';

      for (const vt of dv) {
        const vUrl: string = vt.baseUrl || '';
        if (!vUrl) continue;
        const codec = (vt.codecs || '').includes('av1') ? 'AV1' : (vt.codecs || '').includes('avc') ? 'H.264' : '';
        const h = vt.height || 0;
        const fps = vt.frameRate || '';
        const label = [codec, h + 'p', fps ? fps + 'fps' : ''].filter(Boolean).join(' ');
        const vBr = vt.bandwidth || 0;
        const aBr = bestAudio?.bandwidth || 0;

        videos.push({
          url: vUrl, audioUrl: audUrl || undefined,
          filename: `${title} [${label}].mp4`,
          extension: 'mp4',
          fileSize: Math.round((vBr + aBr) * (dur || 1) / 8),
          duration: dur, width: vt.width || 0, height: h, poster,
          // Store segment list for FLV backing
          segments: undefined,
        });
      }
      console.log('[MediaDL] DASH:', videos.length, 'qualities');
      return videos;
    }
  }

  // ================================================================
  // FLV (durl): each quality = MULTIPLE segments
  // Collect all segment URLs → download all → cat *.flv > output
  // ================================================================
  if (durl && durl.length) {
    const segmentUrls: string[] = [];
    let totalSize = 0;
    for (const seg of durl) {
      const u = seg.url || '';
      if (u) { segmentUrls.push(u); totalSize += (seg.size || 0); }
    }
    if (segmentUrls.length > 0) {
      // Store first segment as url, all segments in segments[]
      videos.push({
        url: segmentUrls[0],
        filename: `${title} [FLV].flv`,
        extension: 'flv',
        fileSize: totalSize,
        duration: dur, width: 0, height: 0, poster,
        segments: segmentUrls,
        audioUrl: undefined,
      });
      console.log('[MediaDL] FLV: 1 quality,', segmentUrls.length, 'segments');
      return videos;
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
