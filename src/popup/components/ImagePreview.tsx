import React, { useState, useEffect, useCallback } from 'react';
import type { ImageInfo } from '../../shared/types';
import styles from '../styles/ImagePreview.module.css';

interface ImagePreviewProps {
  image: ImageInfo;
  onClose: () => void;
}

export const ImagePreview: React.FC<ImagePreviewProps> = ({ image, onClose }) => {
  const [imgError, setImgError] = useState(false);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    },
    [onClose]
  );

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  const handleOpenTab = () => {
    chrome.tabs.create({ url: image.url, active: true });
  };

  return (
    <div className={styles.overlay} onClick={onClose}>
      <span className={styles.closeHint}>ESC 或点击关闭</span>
      {imgError ? (
        <div className={styles.broken}>⚠ 图片加载失败</div>
      ) : (
        <img
          className={styles.image}
          src={image.url}
          alt=""
          onError={() => setImgError(true)}
        />
      )}
      <div className={styles.info}>
        <span>
          {image.width > 0 ? `${image.width}×${image.height}` : ''}
          {image.width > 0 ? ' · ' : ''}
          {image.extension.toUpperCase()}
        </span>
        <button
          className={styles.openBtn}
          onClick={(e) => {
            e.stopPropagation();
            handleOpenTab();
          }}
        >
          在新标签打开
        </button>
        <button className={styles.closeBtn} onClick={onClose}>
          关闭
        </button>
      </div>
    </div>
  );
};
