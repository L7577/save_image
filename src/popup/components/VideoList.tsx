import React from 'react';
import type { VideoInfo } from '../../shared/types';

interface VideoListProps {
  videos: VideoInfo[];
  selectedUrl: string | null;
  onSelect: (url: string) => void;
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return '';
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)}MB`;
  return `${(bytes / 1073741824).toFixed(2)}GB`;
}

function formatDuration(s: number): string {
  if (s <= 0) return '';
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

const S: Record<string, React.CSSProperties> = {
  c: { padding: '8px 12px', maxHeight: '400px', overflowY: 'auto' },
  hdr: { fontSize: 12, color: '#888', marginBottom: 6 },
  row: { display: 'flex', alignItems: 'center', padding: '6px 8px', marginBottom: 4, borderRadius: 6, border: '1px solid #e0e0e0', cursor: 'pointer', background: '#fff', fontSize: 12 },
  sel: { borderColor: '#4a90d9', background: '#f0f6ff' },
  radio: { width: 14, height: 14, borderRadius: 7, border: '2px solid #999', marginRight: 10, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: '#4a90d9', background: '#4a90d9', boxShadow: 'inset 0 0 0 2px #fff' },
  info: { flex: 1, minWidth: 0 },
  title: { color: '#333', fontSize: 12, marginBottom: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  meta: { color: '#999', fontSize: 11 },
  badge: { marginLeft: 8, padding: '1px 6px', borderRadius: 3, fontSize: 10, background: '#eee', color: '#666', whiteSpace: 'nowrap' },
  empty: { textAlign: 'center' as const, color: '#999', padding: 40, fontSize: 14 },
};

export const VideoList: React.FC<VideoListProps> = ({ videos, selectedUrl, onSelect }) => {
  if (videos.length === 0) return <div style={S.empty}>此页面未检测到视频</div>;

  return (
    <div style={S.c}>
      <div style={S.hdr}>选择一个画质下载</div>
      {videos.map((v) => {
        const sel = v.url === selectedUrl;
        return (
          <div key={v.url} style={{ ...S.row, ...(sel ? S.sel : {}) }} onClick={() => onSelect(v.url)}>
            <div style={{ ...S.radio, ...(sel ? S.radioOn : {}) }} />
            <div style={S.info}>
              <div style={S.title}>{v.filename}</div>
              <div style={S.meta}>
                {v.width > 0 ? `${v.width}×${v.height} · ` : ''}{v.extension.toUpperCase()}
                {v.duration > 0 ? ` · ${formatDuration(v.duration)}` : ''}
                {v.fileSize > 0 ? ` · ${formatSize(v.fileSize)}` : ''}
              </div>
            </div>
            {v.segments ? <span style={S.badge}>{v.segments.length}段需拼</span> : v.audioUrl ? <span style={S.badge}>需合并</span> : <span style={S.badge}>直接</span>}
          </div>
        );
      })}
    </div>
  );
};
