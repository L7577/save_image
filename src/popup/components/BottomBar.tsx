import React from 'react';
import styles from '../styles/BottomBar.module.css';

interface BottomBarProps {
  selectedCount: number;
  subDirectory: string;
  onSubDirectoryChange: (dir: string) => void;
  onDownload: () => void;
  downloading: boolean;
  activeTab?: 'image' | 'video';
  statusText?: string | null;
}

export const BottomBar: React.FC<BottomBarProps> = ({
  selectedCount, subDirectory, onSubDirectoryChange, onDownload, downloading, activeTab = 'image', statusText,
}) => {
  const unit = activeTab === 'video' ? '个' : '张';
  const defaultLabel = activeTab === 'video' ? '📥 下载视频' : '📥 下载选中图片';
  const displayLabel = downloading && statusText
    ? (statusText === 'downloading' ? '⬇️ 下载中...'
      : statusText === 'merging' ? '🔄 合并中...'
      : statusText === 'error' ? '❌ 下载失败'
      : '✅ 下载完成')
    : downloading ? '下载中...'
    : defaultLabel;
  return (
    <div className={styles.container}>
      <span className={styles.selectedCount}>已选 {selectedCount} {unit}</span>
      <div className={styles.dirInput}>
        <label htmlFor="subdir">保存到:</label>
        <input id="subdir" type="text" value={subDirectory} onChange={(e) => onSubDirectoryChange(e.target.value)} placeholder="默认下载目录" />
      </div>
      <button className={styles.downloadButton} disabled={selectedCount === 0 || downloading} onClick={onDownload}>
        {displayLabel}
      </button>
    </div>
  );
};
