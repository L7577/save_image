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
    const selected = activeTab === 'image'
      ? imageCtx.images.filter((img) => imageCtx.selectedIds.has(img.url))
      : videoCtx.videos.filter((v) => videoCtx.selectedIds.has(v.url));
    if (selected.length === 0) return;

    setDownloading(true);
    const dir = subDirectory.trim() || 'downloads';

    for (const item of selected) {
      const filename = `${dir}/${(item as any).filename}`;
      // Download main URL
      chrome.runtime.sendMessage({ type: 'DOWNLOAD_URL', url: item.url, filename });
      // Download audio track if DASH
      if ((item as any).audioUrl) {
        const audioName = filename.replace(/\.\w+$/, '.m4a');
        chrome.runtime.sendMessage({ type: 'DOWNLOAD_URL', url: (item as any).audioUrl, filename: audioName });
      }
    }
    setTimeout(() => setDownloading(false), 500);
  }, [activeTab, imageCtx.images, imageCtx.selectedIds, videoCtx.videos, videoCtx.selectedIds, subDirectory]);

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
        onSelectAll={activeTab === 'image' ? imageCtx.selectAll : videoCtx.selectAll}
        onDeselectAll={activeTab === 'image' ? imageCtx.deselectAll : videoCtx.deselectAll}
        totalCount={items.length} selectedCount={selIds.size}
      />
      {activeTab === 'image' ? (
        <ImageGrid images={(imageCtx as any).filteredImages} selectedIds={imageCtx.selectedIds}
          onToggle={imageCtx.toggleImage} onPreview={setPreviewImage} />
      ) : (
        <VideoList videos={videoCtx.videos} selectedIds={videoCtx.selectedIds}
          onToggle={videoCtx.toggleVideo} onSelectAll={videoCtx.selectAll} />
      )}
      {previewImage && <ImagePreview image={previewImage} onClose={() => setPreviewImage(null)} />}
      <BottomBar selectedCount={selIds.size} subDirectory={subDirectory} onSubDirectoryChange={setSubDirectory}
        onDownload={handleDownload} downloading={downloading} activeTab={activeTab} />
    </>
  );
};

export default App;
