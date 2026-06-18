import { useState, useEffect, useCallback, useMemo } from 'react';
import type { VideoInfo } from '../../shared/types';
import { requestVideoScan } from '../../shared/messages';

interface UseVideosReturn {
  videos: VideoInfo[];
  selectedIds: Set<string>;
  loading: boolean;
  error: string | null;
  toggleVideo: (url: string) => void;
  selectAll: () => void;
  deselectAll: () => void;
  retry: () => void;
}

export function useVideos(): UseVideosReturn {
  const [videos, setVideos] = useState<VideoInfo[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchVideos = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const domVideos = await requestVideoScan();
      domVideos.sort((a, b) => b.fileSize - a.fileSize);
      setVideos(domVideos);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to scan videos');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchVideos(); }, [fetchVideos]);

  const toggleVideo = useCallback((url: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(url) ? next.delete(url) : next.add(url);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(videos.map((v) => v.url)));
  }, [videos]);

  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  return { videos, selectedIds, loading, error, toggleVideo, selectAll, deselectAll, retry: fetchVideos };
}
