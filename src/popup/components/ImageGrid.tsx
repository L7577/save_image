import React from 'react';
import type { ImageInfo } from '../../shared/types';
import { ImageCard } from './ImageCard';
import styles from '../styles/ImageGrid.module.css';

interface ImageGridProps {
  images: ImageInfo[];
  selectedIds: Set<string>;
  onToggle: (url: string) => void;
  onPreview: (image: ImageInfo) => void;
}

export const ImageGrid: React.FC<ImageGridProps> = ({
  images,
  selectedIds,
  onToggle,
  onPreview,
}) => {
  return (
    <div className={styles.grid}>
      {images.map((img) => (
        <ImageCard
          key={img.url}
          image={img}
          selected={selectedIds.has(img.url)}
          onToggle={onToggle}
          onPreview={onPreview}
        />
      ))}
    </div>
  );
};
