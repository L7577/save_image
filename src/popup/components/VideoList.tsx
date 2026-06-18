import React from 'react';
import type { VideoInfo } from '../../shared/types';

interface VideoListProps {
  videos: VideoInfo[];
  selectedIds: Set<string>;
  onToggle: (url: string) => void;
  onSelectAll: () => void;
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return '';
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)}MB`;
  return `${(bytes / 1073741824).toFixed(2)}GB`;
}

function formatDuration(s: number): string {
  if (s <= 0) return '';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: '8px 12px', maxHeight: '400px', overflowY: 'auto' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: 12, color: '#888' },
  row: { display: 'flex', alignItems: 'center', padding: '6px 8px', marginBottom: 4, borderRadius: 6, border: '1px solid #e0e0e0', cursor: 'pointer', background: '#fff', fontSize: 12 },
  rowSelected: { borderColor: '#4a90d9', background: '#f0f6ff' },
  checkbox: { marginRight: 10, width: 16, height: 16 },
  info: { flex: 1 },
  title: { color: '#333', fontSize: 12, marginBottom: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 280 },
  meta: { color: '#999', fontSize: 11 },
  badge: { marginLeft: 8, padding: '1px 6px', borderRadius: 3, fontSize: 10, background: '#eee', color: '#666' },
  selectAllBtn: { border: 'none', background: 'transparent', color: '#4a90d9', cursor: 'pointer', fontSize: 12 },
  empty: { textAlign: 'center', color: '#999', padding: 40, fontSize: 14 },
};

export const VideoList: React.FC<VideoListProps> = ({ videos, selectedIds, onToggle, onSelectAll }) => {
  if (videos.length === 0) return <div style={styles.empty}>此页面未检测到视频</div>;

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span>{videos.length} 个画质</span>
        <button style={styles.selectAllBtn} onClick={onSelectAll}>全选</button>
      </div>
      {videos.map((v) => {
        const sel = selectedIds.has(v.url);
        return (
          <div key={v.url} style={{ ...styles.row, ...(sel ? styles.rowSelected : {}) }} onClick={() => onToggle(v.url)}>
            <input type="checkbox" style={styles.checkbox} checked={sel} onChange={() => onToggle(v.url)} onClick={(e) => e.stopPropagation()} />
            <div style={styles.info}>
              <div style={styles.title}>{v.filename}</div>
              <div style={styles.meta}>
                {v.width > 0 ? `${v.width}×${v.height} · ` : ''}
                {v.extension.toUpperCase()}
                {v.duration > 0 ? ` · ${formatDuration(v.duration)}` : ''}
                {v.fileSize > 0 ? ` · ${formatSize(v.fileSize)}` : ''}
              </div>
            </div>
            {v.audioUrl ? <span style={styles.badge}>需合并</span> : <span style={styles.badge}>完整</span>}
          </div>
        );
      })}
    </div>
  );
};
