/**
 * DASH fMP4 muxer: merges video.m4s + audio.m4s → single .mp4
 *
 * Strategy: use mp4box.js for reliable ISOBMFF parsing (box discovery),
 * byte-splicing for output assembly. mp4box does the hard work of
 * navigating the box tree; we do the simple work of splicing bytes.
 */

// mp4box package.json has broken exports, use direct CJS path
import { createFile } from '../../node_modules/mp4box/dist/mp4box.all.cjs';

interface FoundBox {
  start: number;  // offset from buffer start
  size: number;   // total box size including header
}

function boxStart(b: any): number {
  return b.start || b._start || 0;
}
function boxSize(b: any): number {
  return b.size || 0;
}

export function muxDash(videoBuf: ArrayBuffer, audioBuf: ArrayBuffer): ArrayBuffer {
  // --- Phase 1: Parse both files with mp4box to discover box layout ---
  const vFile = createFile();
  const aFile = createFile();

  vFile.appendBuffer(videoBuf as any);
  vFile.flush();
  aFile.appendBuffer(audioBuf as any);
  aFile.flush();

  // onReady may be async; check moov directly
  if (!(vFile as any).moov || !(aFile as any).moov) {
    throw new Error('mp4box failed to parse m4s files: vMoov=' + !!(vFile as any).moov + ' aMoov=' + !!(aFile as any).moov);
  }

  // --- Phase 2: Find key boxes ---
  console.log('[muxer] vFile.boxes:', (vFile as any).boxes?.map((b: any) => b.type).join(','));
  console.log('[muxer] aFile.boxes:', (aFile as any).boxes?.map((b: any) => b.type).join(','));
  console.log('[muxer] vFile.moov:', !!(vFile as any).moov, 'aFile.moov:', !!(aFile as any).moov);

  const vFtypBox = (vFile as any).boxes.find((b: any) => b.type === 'ftyp');
  if (!vFtypBox) throw new Error('Video m4s: missing ftyp');

  const vMoov = (vFile as any).moov;
  if (!vMoov) throw new Error('Video m4s: missing moov');

  const aMoov = (aFile as any).moov;
  if (!aMoov) throw new Error('Audio m4s: missing moov');

  // Find trak boxes
  const vTrak = (vMoov as any).boxes?.find((b: any) => b.type === 'trak');
  const aTrak = (aMoov as any).boxes?.find((b: any) => b.type === 'trak');
  if (!vTrak) throw new Error('Video: missing trak');
  if (!aTrak) throw new Error('Audio: missing trak');

  // Find mvex boxes
  const vMvex = (vMoov as any).boxes?.find((b: any) => b.type === 'mvex');
  const aMvex = (aMoov as any).boxes?.find((b: any) => b.type === 'mvex');

  // Find trex in audio mvex
  let aTrex: any = null;
  if (aMvex && aMvex.boxes) {
    aTrex = aMvex.boxes.find((b: any) => b.type === 'trex');
  }

  // --- Phase 3: Extract raw box bytes from source buffers ---
  const vFtypStart = boxStart(vFtypBox);
  const vFtypSize = boxSize(vFtypBox);
  const vFtyp = videoBuf.slice(vFtypStart, vFtypStart + vFtypSize);

  const vMoovStart = boxStart(vMoov);
  const vMoovSize = boxSize(vMoov);

  // Audio trak to insert (raw bytes)
  const aTrakStart = boxStart(aTrak);
  const aTrakSize = boxSize(aTrak);
  let aTrakRaw = audioBuf.slice(aTrakStart, aTrakStart + aTrakSize);

  // Audio trex to insert (raw bytes)
  let aTrexRaw: ArrayBuffer | null = null;
  if (aTrex) {
    const aTrexStart = boxStart(aTrex);
    const aTrexSize = boxSize(aTrex);
    aTrexRaw = audioBuf.slice(aTrexStart, aTrexStart + aTrexSize);
  }

  // --- Phase 4: Remap track_id in audio components ---
  // Read audio track_id from tkhd
  const aTkhd = aTrak.boxes?.find((b: any) => b.type === 'tkhd');
  let aTid = 1; // default
  if (aTkhd) {
    const tkhdBuf = new Uint8Array(audioBuf.slice(boxStart(aTkhd), boxStart(aTkhd) + 8 + 20)); // header + version/flags + enough bytes
    const ver = tkhdBuf[8]; // version byte (after size+type)
    const idOff = 8 + 4 + (ver === 1 ? 16 : 8); // after version+flags+creation+modification
    if (idOff + 4 <= tkhdBuf.length) {
      aTid = new DataView(tkhdBuf.buffer, tkhdBuf.byteOffset, tkhdBuf.byteLength).getUint32(idOff, false);
    }
  }

  if (aTid !== 2) {
    aTrakRaw = remapTrackIdInBox(aTrakRaw, aTid, 2);
    if (aTrexRaw) aTrexRaw = remapTrackIdInBox(aTrexRaw, aTid, 2);
  }

  // --- Phase 5: Byte-splicing — insert audio_trak + audio_trex into video moov ---
  const vTrakStart = boxStart(vTrak);
  const insertAt = vTrakStart + boxSize(vTrak); // right after video trak, absolute in videoBuf

  const aTrakBytes = aTrakRaw.byteLength;
  const aTrexBytes = aTrexRaw ? aTrexRaw.byteLength : 0;
  const extraMoov = aTrakBytes + aTrexBytes;
  const newMoovSize = vMoovSize + extraMoov;

  // Build new moov
  const newMoov = new Uint8Array(newMoovSize);
  const moovView = new DataView(newMoov.buffer, newMoov.byteOffset, newMoov.byteLength);

  // Write moov header
  moovView.setUint32(0, newMoovSize, false);
  newMoov[4] = 109; newMoov[5] = 111; newMoov[6] = 111; newMoov[7] = 118; // 'moov'

  // Part 1: from moov content start (after header) to insertion point
  const p1SrcStart = vMoovStart + 8; // skip moov header
  const p1Len = insertAt - p1SrcStart;
  newMoov.set(new Uint8Array(videoBuf, p1SrcStart, p1Len), 8);

  // Insert audio_trak
  let wOff = 8 + p1Len;
  newMoov.set(new Uint8Array(aTrakRaw), wOff);
  wOff += aTrakBytes;

  // Part 2: remainder of video moov after insertion point
  if (vMvex && aTrexRaw) {
    const vMvexStart = boxStart(vMvex);
    const vMvexSize = boxSize(vMvex);

    // Copy from after video trak to mvex end
    const p2Len = (vMvexStart + vMvexSize) - insertAt;
    newMoov.set(new Uint8Array(videoBuf, insertAt, p2Len), wOff);
    wOff += p2Len;

    // Insert audio_trex
    newMoov.set(new Uint8Array(aTrexRaw), wOff);
    wOff += aTrexBytes;

    // Copy remainder after mvex
    const restStart = vMvexStart + vMvexSize;
    const restLen = (vMoovStart + vMoovSize) - restStart;
    if (restLen > 0) {
      newMoov.set(new Uint8Array(videoBuf, restStart, restLen), wOff);
      wOff += restLen;
    }

    // Update mvex size header
    const mvexOffInNew = 8 + (vMvexStart - p1SrcStart);
    new DataView(newMoov.buffer, newMoov.byteOffset + mvexOffInNew, 4)
      .setUint32(0, vMvexSize + aTrexBytes, false);
  } else {
    // Simple: copy rest, optionally append trex
    const restLen = (vMoovStart + vMoovSize) - insertAt;
    if (restLen > 0) {
      newMoov.set(new Uint8Array(videoBuf, insertAt, restLen), wOff);
      wOff += restLen;
    }
    if (aTrexRaw) {
      newMoov.set(new Uint8Array(aTrexRaw), wOff);
      wOff += aTrexBytes;
    }
  }

  // --- Phase 6: Collect all fragments ---
  interface Frag {
    data: ArrayBuffer;
    baseTime: number;
    isVideo: boolean;
  }
  const allFrags: Frag[] = [];

  // Helper: walk boxes after moov in a buffer
  function collectFrags(buf: ArrayBuffer, moovStart: number, moovSize: number, isVid: boolean) {
    let off = moovStart + moovSize;
    const view = new DataView(buf);
    while (off + 8 <= buf.byteLength) {
      const size = view.getUint32(off, false);
      if (size < 8 || off + size > buf.byteLength) break;
      const type = String.fromCharCode(
        view.getUint8(off + 4), view.getUint8(off + 5),
        view.getUint8(off + 6), view.getUint8(off + 7),
      );
      if (type === 'moof') {
        // Read baseMediaDecodeTime from tfdt inside traf
        let bt = 0;
        // Walk into traf → tfdt
        let innerOff = off + 8; // skip moof header
        while (innerOff + 8 <= off + size) {
          const is = view.getUint32(innerOff, false);
          if (is < 8 || innerOff + is > off + size) break;
          const it = String.fromCharCode(
            view.getUint8(innerOff + 4), view.getUint8(innerOff + 5),
            view.getUint8(innerOff + 6), view.getUint8(innerOff + 7),
          );
          if (it === 'traf') {
            // Scan traf children for tfdt
            let tfOff = innerOff + 8;
            while (tfOff + 8 <= innerOff + is) {
              const tfs = view.getUint32(tfOff, false);
              if (tfs < 8 || tfOff + tfs > innerOff + is) break;
              const tft = String.fromCharCode(
                view.getUint8(tfOff + 4), view.getUint8(tfOff + 5),
                view.getUint8(tfOff + 6), view.getUint8(tfOff + 7),
              );
              if (tft === 'tfdt') {
                const ver = view.getUint8(tfOff + 8);
                if (ver === 1) {
                  const hi = view.getUint32(tfOff + 12, false);
                  const lo = view.getUint32(tfOff + 16, false);
                  bt = hi * 4294967296 + lo;
                } else {
                  bt = view.getUint32(tfOff + 12, false);
                }
                break;
              }
              tfOff += tfs;
            }
            break;
          }
          innerOff += is;
        }

        // Find next box after moof (should be mdat)
        const nextOff = off + size;
        let fragEnd = nextOff;
        if (nextOff + 8 <= buf.byteLength) {
          const ns = view.getUint32(nextOff, false);
          const nt = String.fromCharCode(
            view.getUint8(nextOff + 4), view.getUint8(nextOff + 5),
            view.getUint8(nextOff + 6), view.getUint8(nextOff + 7),
          );
          if (nt === 'mdat') {
            fragEnd = nextOff + ns;
          }
        }

        allFrags.push({ data: buf.slice(off, fragEnd), baseTime: bt, isVideo: isVid });
        off = fragEnd;
      } else {
        off += size;
      }
    }
  }

  collectFrags(videoBuf, vMoovStart, vMoovSize, true);
  collectFrags(audioBuf, boxStart(aMoov), boxSize(aMoov), false);

  // Sort by baseMediaDecodeTime
  allFrags.sort((a, b) => a.baseTime - b.baseTime);

  // --- Phase 7: Remap track_id in audio fragments ---
  const processed = allFrags.map(f => {
    if (!f.isVideo && aTid !== 2) {
      return remapTrackIdInFrag(f.data, aTid, 2);
    }
    return f.data;
  });

  // --- Phase 8: Assemble final output ---
  const totalSize = vFtypSize + newMoovSize + processed.reduce((s, f) => s + f.byteLength, 0);
  const output = new Uint8Array(totalSize);
  let outOff = 0;

  output.set(new Uint8Array(vFtyp), outOff); outOff += vFtypSize;
  output.set(newMoov, outOff); outOff += newMoovSize;
  for (const frag of processed) {
    output.set(new Uint8Array(frag), outOff); outOff += frag.byteLength;
  }

  return output.buffer;
}

/**
 * Remap track_id in tkhd/trex/tfhd boxes within a box buffer.
 * Handles correct byte offsets per box type.
 */
function remapTrackIdInBox(buf: ArrayBuffer, oldId: number, newId: number): ArrayBuffer {
  const view = new DataView(buf);
  const out = new Uint8Array(buf); // copy
  const w = new DataView(out.buffer, out.byteOffset, out.byteLength);

  function walk(offset: number, maxOffset: number) {
    while (offset + 8 <= maxOffset) {
      const size = view.getUint32(offset, false);
      if (size < 8 || offset + size > maxOffset) break;
      const type = String.fromCharCode(
        view.getUint8(offset + 4), view.getUint8(offset + 5),
        view.getUint8(offset + 6), view.getUint8(offset + 7),
      );

      if (type === 'tkhd') {
        // tkhd: version(1)+flags(3)+creation(4/8)+modification(4/8)+track_ID(4)
        const ver = view.getUint8(offset + 8);
        const idOff = offset + 8 + 4 + (ver === 1 ? 16 : 8);
        if (view.getUint32(idOff, false) === oldId) {
          w.setUint32(idOff, newId, false);
        }
      } else if (type === 'trex' || type === 'tfhd') {
        // trex/tfhd: version(1)+flags(3)+track_ID(4)
        const idOff = offset + 8 + 4;
        if (view.getUint32(idOff, false) === oldId) {
          w.setUint32(idOff, newId, false);
        }
      }

      // Recurse into container boxes
      const DATA_OFF = offset + 8;
      const MAX = offset + size;
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf'].includes(type)) {
        walk(DATA_OFF, MAX);
      }

      offset += size;
    }
  }

  walk(0, buf.byteLength);
  return out.buffer;
}

/**
 * Remap tfhd track_id in a moof+mdat fragment.
 */
function remapTrackIdInFrag(frag: ArrayBuffer, oldId: number, newId: number): ArrayBuffer {
  return remapTrackIdInBox(frag, oldId, newId);
}
