/** Image metadata extracted from a page */
export interface ImageInfo {
  /** Fully resolved absolute URL of the image */
  url: string;
  /** Natural width in pixels (0 if unknown) */
  width: number;
  /** Natural height in pixels (0 if unknown) */
  height: number;
  /** File extension without dot, e.g. "jpg", "png" */
  extension: string;
  /** How this image was discovered */
  sourceType: 'img' | 'background' | 'lazy' | 'srcset' | 'picture' | 'network' | 'derived';
  /** Original filename extracted from URL */
  filename: string;
  /** File size in bytes from network (0 if unknown) */
  fileSize: number;
}

/** Message from Popup requesting DOM image scan */
export interface ScanRequest {
  type: 'SCAN_IMAGES';
}

/** Response from Content Script with image list */
export interface ScanResponse {
  type: 'SCAN_RESULT';
  images: ImageInfo[];
}

/** Message from Popup requesting network-captured images */
export interface NetworkImagesRequest {
  type: 'GET_NETWORK_IMAGES';
  tabId: number;
}

/** Response from background with network-captured images */
export interface NetworkImagesResponse {
  type: 'NETWORK_IMAGES';
  images: NetworkImageEntry[];
}

export interface NetworkImageEntry {
  url: string;
  size: number;
}

/** Union type for all background messages */
export type BgMessage =
  | NetworkImagesRequest
  | { type: 'DOWNLOAD_URL'; url: string; filename?: string }
  | { type: 'DOWNLOAD_VIDEO'; videoInfo: VideoInfo; filename: string }
  | { type: 'DOWNLOAD_VIDEO_DATA'; data: number[]; filename: string; mimeType: string }
  | { type: 'VIDEO_STATUS'; status: 'downloading' | 'merging' | 'complete' | 'error'; error?: string };

/** Union type for all content script messages */
export type CsMessage = ScanRequest | { type: 'DO_DOWNLOAD_MUX'; videoInfo: VideoInfo; filename: string };

// ================================================================
// Video types (independent from ImageInfo system)
// ================================================================

export interface VideoInfo {
  url: string;
  audioUrl?: string;
  /** FLV: all segment URLs to download and concatenate */
  segments?: string[];
  filename: string;
  extension: string;
  fileSize: number;
  duration: number;
  width: number;
  height: number;
  poster: string;
}
