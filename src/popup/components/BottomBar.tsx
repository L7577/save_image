import React from 'react';
import styles from '../styles/BottomBar.module.css';

interface BottomBarProps {
  selectedCount: number;
  subDirectory: string;
  onSubDirectoryChange: (dir: string) => void;
  onDownload: () => void;
  downloading: boolean;
  activeTab?: 'image' | 'video';
}

export const BottomBar: React.FC<BottomBarProps> = ({
  selectedCount, subDirectory, onSubDirectoryChange, onDownload, downloading, activeTab = 'image',
}) => {
  const unit = activeTab === 'video' ? '个' : '张';
  const label = activeTab === 'video' ? '📋 复制 yt-dlp 命令' : '📥 下载选中图片';
  return (
    <div className={styles.container}>
      <span className={styles.selectedCount}>已选 {selectedCount} {unit}</span>
      <div className={styles.dirInput}>
        <label htmlFor="subdir">保存到:</label>
        <input id="subdir" type="text" value={subDirectory} onChange={(e) => onSubDirectoryChange(e.target.value)} placeholder="默认下载目录" />
      </div>
      <button className={styles.downloadButton} disabled={selectedCount === 0 || downloading} onClick={onDownload}>
        {downloading ? '下载中...' : label}
      </button>
    </div>
  );
};
