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
 * Self-contained DASH/FLV download + mux function injected via executeScript.
 * MUST be fully self-contained (no external references) for serialization.
 */
function injectedDownloadAndMux(videoInfo: {
  url: string; audioUrl?: string; segments?: string[];
  filename: string; extension: string;
}, referer: string): void {
  // ===== ISOBMFF utilities (inline) =====
  interface BoxInfo { offset: number; size: number; type: string; headerSize: number; }
  function rdU32(v: DataView, o: number): number { return v.getUint32(o, false); }
  function rdBox(v: DataView, o: number): BoxInfo | null {
    if (o + 8 > v.byteLength) return null;
    let s = rdU32(v, o);
    const t = String.fromCharCode(v.getUint8(o+4), v.getUint8(o+5), v.getUint8(o+6), v.getUint8(o+7));
    let hs = 8;
    if (s === 1) { if (o+16>v.byteLength) return null; s = rdU32(v,o+8)*4294967296+rdU32(v,o+12); hs=16; }
    else if (s===0) s = v.byteLength - o;
    return {offset:o,size:s,type:t,headerSize:hs};
  }
  function fndBox(v: DataView, start: number, typ: string, sz?: number): BoxInfo | null {
    const end = sz!==undefined ? start+sz : v.byteLength;
    let o = start;
    while (o+8<=end) { const b = rdBox(v,o); if (!b||b.offset+b.size>end) break; if (b.type===typ) return b; o=b.offset+b.size; }
    return null;
  }
  function extBox(buf: ArrayBuffer, b: BoxInfo): ArrayBuffer { return buf.slice(b.offset, b.offset+b.size); }
  function rdTfdt(v: DataView, b: BoxInfo): number {
    if (v.getUint8(b.offset+b.headerSize)===1) { const hi=rdU32(v,b.offset+b.headerSize+4),lo=rdU32(v,b.offset+b.headerSize+8); return hi*4294967296+lo; }
    return rdU32(v,b.offset+b.headerSize+4);
  }
  function rdTkhd(v: DataView, b: BoxInfo): number { const ver=v.getUint8(b.offset+b.headerSize); const idO=b.offset+b.headerSize+4+(ver===1?16:8); return rdU32(v,idO); }
  function remapID(buf: ArrayBuffer, oldId: number, newId: number): ArrayBuffer {
    const view = new DataView(buf); const out = new Uint8Array(buf); const w = new DataView(out.buffer, out.byteOffset, out.byteLength);
    function walk(start: number, size: number) {
      let o=start; const end=start+size;
      while (o+8<=end) { const b=rdBox(view,o); if(!b||b.offset+b.size>end) break;
        const dOff=b.offset+b.headerSize;
        if(b.type==='tkhd'){const ver=view.getUint8(dOff);const idOff=dOff+4+(ver===1?16:8);if(rdU32(view,idOff)===oldId) w.setUint32(idOff,newId,false);}
        else if(b.type==='trex'||b.type==='tfhd'){if(rdU32(view,dOff+4)===oldId) w.setUint32(dOff+4,newId,false);}
        if (['moov','trak','mdia','minf','stbl','mvex','moof','traf'].includes(b.type)) walk(b.offset+b.headerSize,b.size-b.headerSize);
        o=b.offset+b.size; }
    }
    walk(0,buf.byteLength); return out.buffer;
  }

  // ===== DASH mux =====
  function muxDash(vBuf: ArrayBuffer, aBuf: ArrayBuffer): ArrayBuffer {
    const vv=new DataView(vBuf), av=new DataView(aBuf);
    const ftyp=fndBox(vv,0,'ftyp'); if(!ftyp) throw new Error('missing ftyp');
    const vMoov=fndBox(vv,0,'moov'), aMoov=fndBox(av,0,'moov'); if(!vMoov||!aMoov) throw new Error('missing moov');
    const vTrak=fndBox(vv,vMoov.offset+vMoov.headerSize,'trak',vMoov.size-vMoov.headerSize);
    const aTrak=fndBox(av,aMoov.offset+aMoov.headerSize,'trak',aMoov.size-aMoov.headerSize);
    if(!vTrak||!aTrak) throw new Error('missing trak');
    const vTid=rdTkhd(vv,vTrak), aTid=rdTkhd(av,aTrak);
    const vMvex=fndBox(vv,vMoov.offset+vMoov.headerSize,'mvex',vMoov.size-vMoov.headerSize);
    const aMvex=fndBox(av,aMoov.offset+aMoov.headerSize,'mvex',aMoov.size-aMoov.headerSize);
    let aTrex: BoxInfo|null=null;
    if(aMvex) aTrex=fndBox(av,aMvex.offset+aMvex.headerSize,'trex',aMvex.size-aMvex.headerSize);
    // Remap components individually BEFORE assembly to avoid cross-contamination
    let vTrakD=extBox(vBuf,vTrak), aTrakD=extBox(aBuf,aTrak);
    let aTrexD=aTrex?extBox(aBuf,aTrex):null;
    if(vTid!==1) vTrakD=remapID(vTrakD,vTid,1);
    if(aTid!==2){ aTrakD=remapID(aTrakD,aTid,2); if(aTrexD) aTrexD=remapID(aTrexD,aTid,2); }
    // Build new moov: copy video moov up to mvex, append audio trak, append mvex(including audio trex)
    const vMoovInnerOff=vMoov.offset+vMoov.headerSize;
    const preMvexLen=vMvex ? vMvex.offset - vMoovInnerOff : vMoov.size-vMoov.headerSize;
    const vMvexInnerOff=vMvex?vMvex.offset+vMvex.headerSize:0;
    const vMvexInnerSize=vMvex?vMvex.size-vMvex.headerSize:0;
    const newMvexInner=vMvexInnerSize+(aTrexD?aTrexD.byteLength:0);
    const newMvexTotal=8+newMvexInner;
    const newMoovInner=preMvexLen+aTrakD.byteLength+newMvexTotal;
    const tMoov=8+newMoovInner;
    const mo=new Uint8Array(tMoov); const mw=new DataView(mo.buffer,mo.byteOffset,mo.byteLength);
    mw.setUint32(0,tMoov,false); mw.setUint8(4,109); mw.setUint8(5,111); mw.setUint8(6,111); mw.setUint8(7,118);
    // Copy video moov content up to mvex (mvhd + video trak with original IDs... but vTrakD has correct IDs)
    // We need the copy to use the remapped video trak. Copy mvhd then vTrakD.
    const vMvhd=fndBox(vv,vMoovInnerOff,'mvhd',vMoov.size-vMoov.headerSize);
    const vMvhdD=vMvhd?extBox(vBuf,vMvhd):new ArrayBuffer(0);
    let wOff=8;
    // Copy mvhd + remapped video trak
    mo.set(new Uint8Array(vMvhdD),wOff); wOff+=vMvhdD.byteLength;
    mo.set(new Uint8Array(vTrakD),wOff); wOff+=vTrakD.byteLength;
    // Append remapped audio trak
    mo.set(new Uint8Array(aTrakD),wOff); wOff+=aTrakD.byteLength;
    // Build mvex with video mvex inner + audio trex
    const mw2=new DataView(mo.buffer,mo.byteOffset+wOff,newMvexTotal);
    mw2.setUint32(0,newMvexTotal,false); mw2.setUint8(4,109); mw2.setUint8(5,118); mw2.setUint8(6,101); mw2.setUint8(7,120);
    if(vMvex) mo.set(new Uint8Array(vBuf,vMvexInnerOff,vMvexInnerSize),wOff+8);
    if(aTrexD) mo.set(new Uint8Array(aTrexD),wOff+8+vMvexInnerSize);
    const moBuf: ArrayBuffer=mo.buffer.slice(mo.byteOffset,mo.byteOffset+mo.byteLength);
    interface Fr { data: ArrayBuffer; base: number; isVid: boolean; }
    const frs: Fr[]=[];
    let vo=vMoov.offset+vMoov.size; while(vo+8<=vBuf.byteLength){const b=rdBox(vv,vo); if(!b)break;
      if(b.type==='moof'){const tf=fndBox(vv,b.offset+b.headerSize,'tfdt',b.size-b.headerSize); const bt=tf?rdTfdt(vv,tf):0;
        const md=rdBox(vv,b.offset+b.size); const fe=md&&md.type==='mdat'?md.offset+md.size:b.offset+b.size; frs.push({data:vBuf.slice(b.offset,fe),base:bt,isVid:true}); vo=fe;}
      else vo=b.offset+b.size;}
    let ao=aMoov.offset+aMoov.size; while(ao+8<=aBuf.byteLength){const b=rdBox(av,ao); if(!b)break;
      if(b.type==='moof'){const tf=fndBox(av,b.offset+b.headerSize,'tfdt',b.size-b.headerSize); const bt=tf?rdTfdt(av,tf):0;
        const md=rdBox(av,b.offset+b.size); const fe=md&&md.type==='mdat'?md.offset+md.size:b.offset+b.size; frs.push({data:aBuf.slice(b.offset,fe),base:bt,isVid:false}); ao=fe;}
      else ao=b.offset+b.size;}
    frs.sort((a,b)=>a.base-b.base);
    const remap=frs.map(f=>{let d=f.data;const tid=f.isVid?1:2,sid=f.isVid?(vTid!==1?vTid:1):(aTid!==2?aTid:2); if(sid!==tid) d=remapID(d,sid,tid); return d;});
    const fdat=extBox(vBuf,ftyp); const ts=fdat.byteLength+moBuf.byteLength+remap.reduce((s,f)=>s+f.byteLength,0);
    const out=new Uint8Array(ts); let oo=0; out.set(new Uint8Array(fdat),oo); oo+=fdat.byteLength; out.set(new Uint8Array(moBuf),oo); oo+=moBuf.byteLength;
    for(const f of remap){out.set(new Uint8Array(f),oo); oo+=f.byteLength;} return out.buffer;
  }

  // ===== FLV concat =====
  async function fetchFlv(urls: string[]): Promise<ArrayBuffer> {
    const parts: ArrayBuffer[]=[];
    for(let i=0;i<urls.length;i++){ let ok=false,le: Error|null=null;
      for(let a=0;a<3;a++){try{const r=await fetch(urls[i]); if(!r.ok) throw new Error('HTTP '+r.status); parts.push(await r.arrayBuffer()); ok=true; break;}catch(e){le=e instanceof Error?e:new Error(String(e)); if(a<2) await new Promise(rs=>setTimeout(rs,1000));}}
      if(!ok) throw new Error('FLV seg '+ (i+1)+'/'+urls.length+': '+le?.message); }
    const ts=parts.reduce((s,p)=>s+p.byteLength,0); const out=new Uint8Array(ts); let o=0;
    for(const p of parts){out.set(new Uint8Array(p),o); o+=p.byteLength;} return out.buffer;
  }

  // ===== Main =====
  // NOTE: runs in ISOLATED world — chrome.runtime is available, but fetch
  // needs explicit Referer header for Bilibili CDN auth (passed as arg).
  const S = chrome.runtime.sendMessage.bind(chrome.runtime);
  console.log('[MediaDL] injected downloadAndMux entry:', videoInfo.filename, 'referer:', referer.slice(0,60));
  S({ type: 'VIDEO_STATUS', status: 'downloading' });

  async function doWork() {
    try {
      let result: ArrayBuffer;
      if (videoInfo.segments && videoInfo.segments.length > 0) {
        console.log('[MediaDL] FLV path, segments:', videoInfo.segments.length);
        result = await fetchFlv(videoInfo.segments);
      } else if (videoInfo.audioUrl) {
        console.log('[MediaDL] DASH path, fetching video:', videoInfo.url.slice(0,80));
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 60000);
        const vr = await fetch(videoInfo.url, {
          signal: ctrl.signal,
          headers: { 'Referer': referer },
        });
        clearTimeout(t);
        if(!vr.ok) throw new Error('Video fetch: HTTP '+vr.status+' '+vr.statusText);
        console.log('[MediaDL] video fetched, size:', (vr.headers.get('content-length') || 'unknown'));
        console.log('[MediaDL] fetching audio:', videoInfo.audioUrl.slice(0,80));
        const t2 = setTimeout(() => ctrl.abort(), 60000);
        const ar = await fetch(videoInfo.audioUrl, {
          signal: ctrl.signal,
          headers: { 'Referer': referer },
        });
        clearTimeout(t2);
        if(!ar.ok) throw new Error('Audio fetch: HTTP '+ar.status+' '+ar.statusText);
        console.log('[MediaDL] audio fetched, size:', (ar.headers.get('content-length') || 'unknown'));
        S({ type: 'VIDEO_STATUS', status: 'merging' });
        console.log('[MediaDL] muxing...');
        result = muxDash(await vr.arrayBuffer(), await ar.arrayBuffer());
        console.log('[MediaDL] mux done, output:', (result.byteLength/1048576).toFixed(1)+'MB');
      } else { throw new Error('Not DASH or FLV'); }
      // Send blob URL to SW so it can use chrome.downloads.download (supports subdirs)
      const mime = videoInfo.extension==='flv'?'video/x-flv':'video/mp4';
      const blob = new Blob([result], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      console.log('[MediaDL] sending blob URL to SW:', blobUrl.slice(0, 50), 'filename:', videoInfo.filename);
      S({ type: 'VIDEO_BLOB_URL', blobUrl, filename: videoInfo.filename });
      // Keep blob alive until SW downloads it
      setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
      console.log('[MediaDL] injected downloadAndMux done:', videoInfo.filename);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[MediaDL] injected downloadAndMux error:', msg);
      S({ type: 'VIDEO_STATUS', status: 'error', error: msg });
    }
  }

  // Defer async work so executeScript returns immediately
  setTimeout(() => doWork(), 0);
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
              console.warn('[BG] sendMessage failed, injecting via executeScript:', chrome.runtime.lastError.message);
              // Fallback: two-phase injection
              // Phase 1: MAIN world — extract fresh CDN URLs from playinfo
              // Phase 2: ISOLATED world — download+mux with fresh URLs
              const pageUrl = tabs[0]?.url || 'https://www.bilibili.com';

              // Helper: extract fresh URLs from page's playinfo (MAIN world)
              function extractFreshUrls(args: { height: number }): { videoUrl: string; audioUrl: string } | null {
                const w = window as any;
                const pi = w.__mediaDownloaderPlayinfo || w.__playinfo__;
                if (!pi?.data) return null;
                const inner = pi.data;
                const result = inner.result || inner;
                const dash = inner.dash || result.dash;
                const dv = (dash?.video || []) as any[];
                const da = (dash?.audio || []) as any[];
                if (!dv.length) return null;
                const match = dv.find((vt: any) => (vt.height || 0) === args.height)
                  || dv.reduce((best: any, cur: any) =>
                    Math.abs((cur.height || 0) - args.height) < Math.abs((best.height || 0) - args.height) ? cur : best
                  );
                const bestAudio = da.find((a: any) => a.id === 30280) || da[0];
                return {
                  videoUrl: match?.baseUrl || match?.base_url || '',
                  audioUrl: bestAudio?.baseUrl || bestAudio?.base_url || '',
                };
              }

              chrome.scripting.executeScript({
                target: { tabId },
                func: extractFreshUrls,
                args: [{ height: videoInfo.height || 0 }],
                world: 'MAIN',
              }).then((mainResults) => {
                const fresh = mainResults[0]?.result;
                const videoUrl = fresh?.videoUrl || videoInfo.url;
                const audioUrl = fresh?.audioUrl || videoInfo.audioUrl;
                if (fresh) console.log('[BG] refreshed CDN URLs from MAIN world playinfo');
                else console.warn('[BG] could not refresh URLs, using cached');

                // Phase 2: ISOLATED world download
                return chrome.scripting.executeScript({
                  target: { tabId },
                  func: injectedDownloadAndMux,
                  args: [{
                    url: videoUrl,
                    audioUrl: audioUrl,
                    segments: videoInfo.segments,
                    filename: filename.replace(/[\\:*?"<>|]/g, '_'),
                    extension: videoInfo.extension,
                  }, pageUrl],
                });
              }).then(() => {
                console.log('[BG] executeScript injected successfully (ISOLATED world)');
                sendResponse({ ok: true, status: 'downloading' });
              }).catch((injErr: Error) => {
                console.error('[BG] executeScript injection failed:', injErr.message);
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
