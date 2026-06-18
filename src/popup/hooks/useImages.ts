import { useState, useEffect, useCallback, useMemo } from 'react';
import type { ImageInfo } from '../../shared/types';
import { requestImageScan, fetchNetworkImages } from '../../shared/messages';

/** Check if a URL looks like a source image (no CDN processing markers) */
function isSourceUrl(url: string): boolean {
  // CDN markers that indicate a processed/thumbnail URL:
  // @264w, !small, ?x-oss-process, ?imageView, _400x300 suffix
  if (/@\d+w/.test(url)) return false;
  if (/!(small|thumb|medium|square|\d+x\d+)/i.test(url)) return false;
  if (/\?x-oss-process/.test(url)) return false;
  if (/\?imageView\d*\//.test(url)) return false;
  if (/\?imageMogr\d*\//.test(url)) return false;
  if (/[_-]\d+x\d+(?=\.\w+($|\?|!|@))/i.test(url)) return false;
  return true;
}

interface UseImagesReturn {
  images: ImageInfo[];
  filteredImages: ImageInfo[];
  selectedIds: Set<string>;
  loading: boolean;
  error: string | null;
  minSize: number;
  showSelectedOnly: boolean;
  showSourceOnly: boolean;
  sourceCount: number;
  selectAll: () => void;
  deselectAll: () => void;
  invertSelection: () => void;
  toggleImage: (url: string) => void;
  setMinSize: (size: number) => void;
  setShowSelectedOnly: (show: boolean) => void;
  setShowSourceOnly: (show: boolean) => void;
  retry: () => void;
}

export function useImages(opts?: { enabled?: boolean }): UseImagesReturn {
  const enabled = opts?.enabled ?? true;
  const [images, setImages] = useState<ImageInfo[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [minSize, setMinSize] = useState(500);
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);
  const [showSourceOnly, setShowSourceOnly] = useState(true);

  const fetchImages = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const domImages = await requestImageScan();

      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = tabs[0]?.id;
      const netImages = tabId ? await fetchNetworkImages(tabId) : [];

      const seen = new Set<string>();
      const merged: ImageInfo[] = [];

      for (const img of domImages) {
        seen.add(img.url);
        merged.push(img);
      }

      for (const img of netImages) {
        if (!seen.has(img.url)) {
          seen.add(img.url);
          merged.push(img);
        } else {
          const existing = merged.find((x) => x.url === img.url);
          if (existing && img.fileSize > 0) {
            existing.fileSize = img.fileSize;
          }
        }
      }

      merged.sort((a, b) => {
        if (b.fileSize !== a.fileSize) return b.fileSize - a.fileSize;
        return (b.width * b.height) - (a.width * a.height);
      });

      setImages(merged);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to scan images');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) fetchImages(); else setLoading(false);
  }, [fetchImages, enabled]);

  const sourceCount = useMemo(
    () => images.filter((img) => isSourceUrl(img.url) || img.sourceType === 'derived' || img.sourceType === 'network').length,
    [images]
  );

  const filteredImages = useMemo(() => {
    let filtered = images;

    // Source-only filter (applied first, preempts other filters)
    if (showSourceOnly) {
      filtered = filtered.filter(
        (img) => isSourceUrl(img.url) || img.sourceType === 'derived' || img.sourceType === 'network'
      );
    }

    if (minSize > 0) {
      filtered = filtered.filter(
        (img) => (img.width === 0 && img.height === 0) || img.width >= minSize || img.height >= minSize
      );
    }

    if (showSelectedOnly) {
      filtered = filtered.filter((img) => selectedIds.has(img.url));
    }

    return filtered;
  }, [images, minSize, showSelectedOnly, showSourceOnly, selectedIds]);

  const selectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      filteredImages.forEach((img) => next.add(img.url));
      return next;
    });
  }, [filteredImages]);

  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const invertSelection = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set<string>();
      filteredImages.forEach((img) => {
        if (!prev.has(img.url)) next.add(img.url);
      });
      return next;
    });
  }, [filteredImages]);

  const toggleImage = useCallback((url: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(url)) {
        next.delete(url);
      } else {
        next.add(url);
      }
      return next;
    });
  }, []);

  const retry = useCallback(() => {
    fetchImages();
  }, [fetchImages]);

  return {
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
  };
}
