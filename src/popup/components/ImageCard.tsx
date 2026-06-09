import React, { useState } from 'react';
import type { ImageInfo } from '../../shared/types';
import styles from '../styles/ImageCard.module.css';

interface ImageCardProps {
  image: ImageInfo;
  selected: boolean;
  onToggle: (url: string) => void;
  onPreview: (image: ImageInfo) => void;
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return '';
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${(bytes / 1048576).toFixed(1)}MB`;
}

export const ImageCard: React.FC<ImageCardProps> = ({ image, selected, onToggle, onPreview }) => {
  const [imgError, setImgError] = useState(false);

  const handleCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    onToggle(image.url);
  };

  const handleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    onPreview(image);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    e.preventDefault();
    onToggle(image.url);
  };

  const isNetworkSource = image.sourceType === 'network';
  const sizeStr = formatSize(image.fileSize);

  return (
    <div
      className={`${styles.card} ${selected ? styles.selected : ''}`}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      title={isNetworkSource ? '🌐 网络抓取 | 点击查看大图 | 双击勾选' : '点击查看大图 | 双击勾选'}
    >
      <input
        type="checkbox"
        className={styles.checkbox}
        checked={selected}
        onChange={handleCheckboxChange}
        onClick={(e) => e.stopPropagation()}
      />
      {isNetworkSource && <span className={styles.badge}>🌐</span>}
      {imgError ? (
        <div className={styles.broken}>⚠ 无法加载</div>
      ) : (
        <img
          className={styles.thumbnail}
          src={image.url}
          alt=""
          loading="lazy"
          onError={() => setImgError(true)}
        />
      )}
      <div className={styles.info}>
        <span className={styles.size}>
          {image.width > 0 ? `${image.width}×${image.height}` : '尺寸未知'}
        </span>
        {sizeStr && <span className={styles.fileSize}>{sizeStr}</span>}
        <span className={styles.extension}>{image.extension}</span>
      </div>
    </div>
  );
};
