import React, { useState, useCallback, useMemo } from 'react';
import { useImages } from './hooks/useImages';
import { Toolbar } from './components/Toolbar';
import { ImageGrid } from './components/ImageGrid';
import { BottomBar } from './components/BottomBar';
import { EmptyState } from './components/EmptyState';
import { ImagePreview } from './components/ImagePreview';
import type { ImageInfo } from '../shared/types';

const App: React.FC = () => {
  const {
    images,
    filteredImages,
    selectedIds,
    loading,
    error,
    minSize,
    showSelectedOnly,
    showSourceOnly,
    sourceCount,
    selectAll,
    deselectAll,
    invertSelection,
    toggleImage,
    setMinSize,
    setShowSelectedOnly,
    setShowSourceOnly,
    retry,
  } = useImages();

  const [subDirectory, setSubDirectory] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [previewImage, setPreviewImage] = useState<ImageInfo | null>(null);

  const subDirDefault = useMemo(() => {
    if (images.length > 0) {
      try {
        let hostname = new URL(images[0].url).hostname;
        // Strip 'www.' prefix
        hostname = hostname.replace(/^www\./, '');
        // Split into parts: ['zhihu','com'] or ['images','unsplash','com']
        const parts = hostname.split('.');
        // Take the main site name:
        // - 'example.com' (2 parts) → 'example'
        // - 'images.unsplash.com' (3+ parts) → 'unsplash' (just before TLD)
        const siteName = parts.length >= 3 ? parts[parts.length - 2] : parts[0];
        return siteName;
      } catch {
        return '';
      }
    }
    return '';
  }, [images]);

  React.useEffect(() => {
    if (!subDirectory && subDirDefault) {
      setSubDirectory(subDirDefault);
    }
  }, [subDirDefault, subDirectory]);

  const handleDownload = useCallback(async () => {
    const selectedImages = images.filter((img) => selectedIds.has(img.url));
    if (selectedImages.length === 0) return;

    setDownloading(true);
    const dir = subDirectory.trim() || 'images';

    for (const img of selectedImages) {
      const filename = `${dir}/${img.filename}`;
      try {
        await chrome.downloads.download({
          url: img.url,
          filename,
          saveAs: false,
        });
      } catch {
        console.warn(`Failed to download: ${img.url}`);
      }
    }

    setDownloading(false);
  }, [images, selectedIds, subDirectory]);

  if (loading) {
    return <EmptyState type="empty" message="正在扫描图片..." />;
  }

  if (error) {
    return <EmptyState type="error" message={error} onRetry={retry} />;
  }

  if (images.length === 0) {
    return <EmptyState type="empty" />;
  }

  return (
    <>
      <Toolbar
        minSize={minSize}
        onMinSizeChange={setMinSize}
        showSelectedOnly={showSelectedOnly}
        onShowSelectedOnlyChange={setShowSelectedOnly}
        showSourceOnly={showSourceOnly}
        onShowSourceOnlyChange={setShowSourceOnly}
        onSelectAll={selectAll}
        onDeselectAll={deselectAll}
        onInvertSelection={invertSelection}
        totalCount={images.length}
        visibleCount={filteredImages.length}
        selectedCount={selectedIds.size}
        sourceCount={sourceCount}
      />
      <ImageGrid
        images={filteredImages}
        selectedIds={selectedIds}
        onToggle={toggleImage}
        onPreview={setPreviewImage}
      />
      {previewImage && (
        <ImagePreview
          image={previewImage}
          onClose={() => setPreviewImage(null)}
        />
      )}
      <BottomBar
        selectedCount={selectedIds.size}
        subDirectory={subDirectory}
        onSubDirectoryChange={setSubDirectory}
        onDownload={handleDownload}
        downloading={downloading}
      />
    </>
  );
};

export default App;
