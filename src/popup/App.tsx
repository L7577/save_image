import React, { useState, useCallback } from 'react';
import { useImages } from './hooks/useImages';
import { useVideos } from './hooks/useVideos';
import { Toolbar } from './components/Toolbar';
import { ImageGrid } from './components/ImageGrid';
import { VideoList } from './components/VideoList';
import { BottomBar } from './components/BottomBar';
import { EmptyState } from './components/EmptyState';
import { ImagePreview } from './components/ImagePreview';
import type { ImageInfo } from '../shared/types';

type MediaTab = 'image' | 'video';

const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<MediaTab>('image');
  const [tabReady, setTabReady] = useState(false);

  // Detect page type and default to video tab on Bilibili
  React.useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs[0]?.url || '';
      if (/bilibili\.com/i.test(url)) setActiveTab('video');
      setTabReady(true);
    });
  }, []);

  const imageCtx = useImages({ enabled: activeTab === 'image' || !tabReady });
  const videoCtx = useVideos();
  const ctx = activeTab === 'image' ? imageCtx : videoCtx;

  const [subDirectory, setSubDirectory] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [previewImage, setPreviewImage] = useState<ImageInfo | null>(null);

  // Default subdirectory from active tab
  React.useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      try {
        const hostname = new URL(tabs[0]?.url || '').hostname.replace(/^www\./, '');
        const parts = hostname.split('.');
        const siteName = parts.length >= 3 ? parts[parts.length - 2] : parts[0];
        if (!subDirectory) setSubDirectory(siteName);
      } catch {}
    });
  }, [activeTab]);

  const handleDownload = useCallback(() => {
    setDownloading(true);
    const dir = subDirectory.trim() || 'downloads';

    if (activeTab === 'image') {
      // Images: batch download all selected
      const sel = imageCtx.images.filter((img) => imageCtx.selectedIds.has(img.url));
      for (const img of sel) {
        const f = `${dir}/${img.filename}`;
        chrome.runtime.sendMessage({ type: 'DOWNLOAD_URL', url: img.url, filename: f });
      }
    } else {
      // Video: single quality download
      const sel = videoCtx.videos.find((v) => v.url === videoCtx.selectedUrl);
      if (sel) {
        const f = `${dir}/${sel.filename}`;
        chrome.runtime.sendMessage({ type: 'DOWNLOAD_URL', url: sel.url, filename: f });
        if (sel.audioUrl) {
          const af = f.replace(/\.\w+$/, '.m4a');
          chrome.runtime.sendMessage({ type: 'DOWNLOAD_URL', url: sel.audioUrl, filename: af });
        }
      }
    }
    setTimeout(() => setDownloading(false), 500);
  }, [activeTab, imageCtx.images, imageCtx.selectedIds, videoCtx.videos, videoCtx.selectedUrl, subDirectory]);

  if ('loading' in ctx && ctx.loading) {
    return <EmptyState type="empty" message="正在扫描..." />;
  }
  if ('error' in ctx && ctx.error) {
    const retryFn = 'retry' in ctx ? (ctx as any).retry as (() => void) : undefined;
    return <EmptyState type="error" message={ctx.error} onRetry={retryFn} />;
  }

  const items = 'images' in ctx ? ctx.images : ('videos' in ctx ? ctx.videos : []);
  const selIds = 'selectedIds' in ctx ? ctx.selectedIds : new Set<string>();

  if (items.length === 0) {
    return (
      <>
        <Toolbar activeTab={activeTab} onTabChange={setActiveTab} imageCount={imageCtx.images.length} videoCount={videoCtx.videos.length}
          onSelectAll={() => {}} onDeselectAll={() => {}} totalCount={0} selectedCount={0} />
        <EmptyState type="empty" />
      </>
    );
  }

  return (
    <>
      <Toolbar activeTab={activeTab} onTabChange={setActiveTab} imageCount={imageCtx.images.length} videoCount={videoCtx.videos.length}
        minSize={activeTab === 'image' ? (imageCtx as any).minSize : undefined}
        onMinSizeChange={activeTab === 'image' ? (imageCtx as any).setMinSize : undefined}
        showSelectedOnly={activeTab === 'image' ? (imageCtx as any).showSelectedOnly : undefined}
        onShowSelectedOnlyChange={activeTab === 'image' ? (imageCtx as any).setShowSelectedOnly : undefined}
        showSourceOnly={activeTab === 'image' ? (imageCtx as any).showSourceOnly : undefined}
        onShowSourceOnlyChange={activeTab === 'image' ? (imageCtx as any).setShowSourceOnly : undefined}
        sourceCount={activeTab === 'image' ? (imageCtx as any).sourceCount : undefined}
        onSelectAll={activeTab === 'image' ? imageCtx.selectAll : () => {}}
        onDeselectAll={activeTab === 'image' ? imageCtx.deselectAll : () => {}}
        totalCount={items.length} selectedCount={activeTab === 'image' ? selIds.size : (videoCtx.selectedUrl ? 1 : 0)}
      />
      {activeTab === 'image' ? (
        <ImageGrid images={(imageCtx as any).filteredImages} selectedIds={imageCtx.selectedIds}
          onToggle={imageCtx.toggleImage} onPreview={setPreviewImage} />
      ) : (
        <VideoList videos={videoCtx.videos} selectedUrl={videoCtx.selectedUrl}
          onSelect={videoCtx.selectVideo} />
      )}
      {previewImage && <ImagePreview image={previewImage} onClose={() => setPreviewImage(null)} />}
      <BottomBar selectedCount={activeTab === 'image' ? selIds.size : (videoCtx.selectedUrl ? 1 : 0)} subDirectory={subDirectory} onSubDirectoryChange={setSubDirectory}
        onDownload={handleDownload} downloading={downloading} activeTab={activeTab} />
    </>
  );
};

export default App;
