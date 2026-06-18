import { useState, useEffect, useCallback } from 'react';
import type { VideoInfo } from '../../shared/types';
import { requestVideoScan } from '../../shared/messages';

interface UseVideosReturn {
  videos: VideoInfo[];
  selectedUrl: string | null;
  loading: boolean;
  error: string | null;
  selectVideo: (url: string) => void;
  retry: () => void;
}

export function useVideos(): UseVideosReturn {
  const [videos, setVideos] = useState<VideoInfo[]>([]);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchVideos = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const domVideos = await requestVideoScan();
      domVideos.sort((a, b) => b.fileSize - a.fileSize);
      setVideos(domVideos);
      // Auto-select first (highest quality)
      if (domVideos.length > 0) setSelectedUrl(domVideos[0].url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to scan videos');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchVideos(); }, [fetchVideos]);

  const selectVideo = useCallback((url: string) => {
    setSelectedUrl((prev) => prev === url ? null : url);
  }, []);

  return { videos, selectedUrl, loading, error, selectVideo, retry: fetchVideos };
}
