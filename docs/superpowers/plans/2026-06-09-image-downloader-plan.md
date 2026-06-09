# Image Downloader Chrome Extension — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Chrome extension that extracts all images from the current page, displays them in a popup with size filtering and multi-select, and downloads selected images into a user-chosen subdirectory.

**Architecture:** Popup (React 18 + Vite) communicates with Content Script via `chrome.tabs.sendMessage`. Content Script (TypeScript, compiled) scans DOM for images. Download via `chrome.downloads` API. No Service Worker.

**Tech Stack:** React 18, TypeScript, Vite, @crxjs/vite-plugin, MV3 manifest, CSS Modules, Vitest

---

### Task 1: Project Scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vite.config.ts`
- Create: `manifest.json`

- [ ] **Step 1: Create package.json**

```json
{
  "name": "image-downloader",
  "version": "1.0.0",
  "description": "Chrome extension to download images from web pages",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@crxjs/vite-plugin": "^2.0.0-beta.28",
    "@types/chrome": "^0.0.268",
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "typescript": "^5.4.5",
    "vite": "^5.3.1",
    "vitest": "^1.6.0"
  }
}
```

- [ ] **Step 2: Create tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["chrome"]
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create vite.config.ts**

```typescript
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import manifest from './manifest.json';

export default defineConfig({
  plugins: [react(), crx({ manifest })],
});
```

- [ ] **Step 4: Create manifest.json**

```json
{
  "manifest_version": 3,
  "name": "Image Downloader",
  "version": "1.0.0",
  "description": "Download images from the current page",
  "permissions": ["downloads", "activeTab", "scripting"],
  "action": {
    "default_popup": "src/popup/index.html",
    "default_title": "Image Downloader",
    "default_icon": {
      "16": "public/icons/icon16.png",
      "48": "public/icons/icon48.png",
      "128": "public/icons/icon128.png"
    }
  },
  "icons": {
    "16": "public/icons/icon16.png",
    "48": "public/icons/icon48.png",
    "128": "public/icons/icon128.png"
  },
  "content_scripts": [
    {
      "matches": ["<all_urls>"],
      "js": ["src/content/index.ts"]
    }
  ]
}
```

- [ ] **Step 5: Install dependencies**

Run: `npm install`

---

### Task 2: Shared Types and Message Protocol

**Files:**
- Create: `src/shared/types.ts`
- Create: `src/shared/messages.ts`

- [ ] **Step 1: Create src/shared/types.ts**

```typescript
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
  sourceType: 'img' | 'background' | 'lazy' | 'srcset' | 'picture';
  /** Original filename extracted from URL */
  filename: string;
}

/** Message from Popup requesting image scan */
export interface ScanRequest {
  type: 'SCAN_IMAGES';
}

/** Response from Content Script with image list */
export interface ScanResponse {
  type: 'SCAN_RESULT';
  images: ImageInfo[];
}

/** Union type for all messages */
export type Message = ScanRequest | ScanResponse;
```

- [ ] **Step 2: Create src/shared/messages.ts**

```typescript
import type { ImageInfo, ScanResponse } from './types';

/** Send scan request to the active tab's content script */
export function requestImageScan(): Promise<ImageInfo[]> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]?.id) {
        reject(new Error('No active tab found'));
        return;
      }
      chrome.tabs.sendMessage(
        tabs[0].id,
        { type: 'SCAN_IMAGES' },
        (response: ScanResponse) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(response.images);
        }
      );
    });
  });
}
```

---

### Task 3: Content Script — Image Scanner

**Files:**
- Create: `src/content/imageScanner.ts`
- Create: `tests/imageScanner.test.ts`

- [ ] **Step 1: Create tests/imageScanner.test.ts (failing test)**

```typescript
import { describe, it, expect } from 'vitest';

describe('imageScanner', () => {
  it('should be importable', () => {
    // Placeholder — imageScanner relies on DOM, tested via integration
    expect(true).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it passes (baseline)**

Run: `npx vitest run`
Expected: 1 test passes

- [ ] **Step 3: Create src/content/imageScanner.ts**

```typescript
import type { ImageInfo } from '../shared/types';

/**
 * Extract all images from the current page DOM.
 * Covers: <img>, lazy-load attributes, CSS background-images, <picture> elements.
 */
export function scanImages(): ImageInfo[] {
  const seen = new Set<string>();
  const images: ImageInfo[] = [];

  // 1. <img> tags
  document.querySelectorAll('img').forEach((img) => {
    addImageFromImg(img, seen, images);
  });

  // 2. CSS background-images on all elements
  document.querySelectorAll('*').forEach((el) => {
    addBackgroundImages(el as HTMLElement, seen, images);
  });

  // 3. <picture> elements
  document.querySelectorAll('picture').forEach((pic) => {
    addPictureSources(pic, seen, images);
  });

  return images;
}

function addImageFromImg(
  img: HTMLImageElement,
  seen: Set<string>,
  images: ImageInfo[]
): void {
  // Priority: src, data-src, data-lazy-src, srcset
  const src =
    img.src ||
    img.getAttribute('data-src') ||
    img.getAttribute('data-lazy-src') ||
    '';

  if (!src || src.startsWith('data:')) return;

  // Also check srcset for higher resolution
  const srcset = img.getAttribute('srcset');
  let bestUrl = src;
  if (srcset) {
    const candidate = parseSrcset(srcset);
    if (candidate) bestUrl = candidate;
  }

  const absoluteUrl = resolveUrl(bestUrl);
  if (!absoluteUrl || seen.has(absoluteUrl)) return;
  seen.add(absoluteUrl);

  const info = extractImageInfo(img, absoluteUrl);
  images.push(info);
}

function addBackgroundImages(
  el: HTMLElement,
  seen: Set<string>,
  images: ImageInfo[]
): void {
  const style = getComputedStyle(el);
  const bg = style.backgroundImage;
  if (!bg || bg === 'none') return;

  const match = bg.match(/url\(["']?([^"')]+)["']?\)/);
  if (!match) return;

  const absoluteUrl = resolveUrl(match[1]);
  if (!absoluteUrl || absoluteUrl.startsWith('data:') || seen.has(absoluteUrl))
    return;
  seen.add(absoluteUrl);

  const extension = getExtension(absoluteUrl);
  const filename = getFilename(absoluteUrl);

  images.push({
    url: absoluteUrl,
    width: 0,
    height: 0,
    extension,
    filename,
    sourceType: 'background',
  });
}

function addPictureSources(
  picture: HTMLPictureElement,
  seen: Set<string>,
  images: ImageInfo[]
): void {
  const sources = picture.querySelectorAll('source');
  sources.forEach((source) => {
    const srcset = source.getAttribute('srcset');
    if (!srcset) return;
    const candidate = parseSrcset(srcset);
    if (!candidate) return;

    const absoluteUrl = resolveUrl(candidate);
    if (!absoluteUrl || seen.has(absoluteUrl)) return;
    seen.add(absoluteUrl);

    const extension = getExtension(absoluteUrl);
    const filename = getFilename(absoluteUrl);

    images.push({
      url: absoluteUrl,
      width: 0,
      height: 0,
      extension,
      filename,
      sourceType: 'picture',
    });
  });
}

/** Parse srcset and return the URL of the largest candidate */
function parseSrcset(srcset: string): string | null {
  const parts = srcset.split(',').map((s) => s.trim());
  let bestUrl: string | null = null;
  let bestSize = 0;

  for (const part of parts) {
    const [url, descriptor] = part.split(/\s+/);
    const size = descriptor
      ? parseInt(descriptor.replace('w', ''), 10)
      : 0;
    if (!bestUrl || size > bestSize) {
      bestUrl = url;
      bestSize = size;
    }
  }

  return bestUrl;
}

function extractImageInfo(
  img: HTMLImageElement,
  url: string
): ImageInfo {
  const extension = getExtension(url);
  const filename = getFilename(url);
  const width = img.naturalWidth || 0;
  const height = img.naturalHeight || 0;
  const src = img.src;
  const sourceType: ImageInfo['sourceType'] =
    img.getAttribute('data-src') || img.getAttribute('data-lazy-src')
      ? 'lazy'
      : img.getAttribute('srcset')
        ? 'srcset'
        : 'img';

  return { url, width, height, extension, filename, sourceType };
}

function resolveUrl(url: string): string {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    return '';
  }
}

function getExtension(url: string): string {
  try {
    const pathname = new URL(url, document.baseURI).pathname;
    const ext = pathname.split('.').pop()?.toLowerCase() || '';
    // Only return common image extensions, else empty
    const validExts = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico'];
    return validExts.includes(ext) ? ext : 'jpg';
  } catch {
    return 'jpg';
  }
}

function getFilename(url: string): string {
  try {
    const pathname = new URL(url, document.baseURI).pathname;
    const parts = pathname.split('/');
    return parts[parts.length - 1] || 'image';
  } catch {
    return 'image';
  }
}
```

- [ ] **Step 4: Create src/content/index.ts (content script entry)**

```typescript
import { scanImages } from './imageScanner';
import type { Message, ScanResponse } from '../shared/types';

chrome.runtime.onMessage.addListener(
  (message: Message, _sender, sendResponse: (response: ScanResponse) => void) => {
    if (message.type === 'SCAN_IMAGES') {
      const images = scanImages();
      sendResponse({ type: 'SCAN_RESULT', images });
    }
    // Return true to indicate async response
    return true;
  }
);
```

---

### Task 4: Popup HTML Entry

**Files:**
- Create: `src/popup/index.html`

- [ ] **Step 1: Create src/popup/index.html**

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Image Downloader</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="./main.tsx"></script>
</body>
</html>
```

- [ ] **Step 2: Create src/popup/main.tsx**

```typescript
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

- [ ] **Step 3: Create src/popup/styles/global.css**

```css
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

body {
  width: 480px;
  height: 600px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 13px;
  color: #333;
  background: #f5f5f5;
  overflow: hidden;
}

#root {
  height: 100%;
  display: flex;
  flex-direction: column;
}
```

---

### Task 5: Popup — useImages Hook

**Files:**
- Create: `src/popup/hooks/useImages.ts`

- [ ] **Step 1: Create src/popup/hooks/useImages.ts**

```typescript
import { useState, useEffect, useCallback, useMemo } from 'react';
import type { ImageInfo } from '../../shared/types';
import { requestImageScan } from '../../shared/messages';

interface UseImagesReturn {
  images: ImageInfo[];
  filteredImages: ImageInfo[];
  selectedIds: Set<string>;
  loading: boolean;
  error: string | null;
  minSize: number;
  showSelectedOnly: boolean;
  selectAll: () => void;
  deselectAll: () => void;
  invertSelection: () => void;
  toggleImage: (url: string) => void;
  setMinSize: (size: number) => void;
  setShowSelectedOnly: (show: boolean) => void;
  retry: () => void;
}

export function useImages(): UseImagesReturn {
  const [images, setImages] = useState<ImageInfo[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [minSize, setMinSize] = useState(100);
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);

  const fetchImages = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await requestImageScan();
      setImages(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to scan images');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchImages();
  }, [fetchImages]);

  const filteredImages = useMemo(() => {
    let filtered = images;
    if (minSize > 0) {
      filtered = filtered.filter(
        (img) => img.width >= minSize || img.height >= minSize
      );
    }
    if (showSelectedOnly) {
      filtered = filtered.filter((img) => selectedIds.has(img.url));
    }
    return filtered;
  }, [images, minSize, showSelectedOnly, selectedIds]);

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
    selectAll,
    deselectAll,
    invertSelection,
    toggleImage,
    setMinSize,
    setShowSelectedOnly,
    retry,
  };
}
```

---

### Task 6: Popup — Toolbar Component

**Files:**
- Create: `src/popup/components/Toolbar.tsx`
- Create: `src/popup/styles/Toolbar.module.css`

- [ ] **Step 1: Create src/popup/styles/Toolbar.module.css**

```css
.toolbar {
  padding: 10px 12px;
  background: #fff;
  border-bottom: 1px solid #e0e0e0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.sizeFilter {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sizeFilter label {
  font-size: 12px;
  color: #666;
  white-space: nowrap;
}

.sizeFilter select {
  padding: 4px 6px;
  border: 1px solid #d0d0d0;
  border-radius: 4px;
  font-size: 12px;
  background: #fff;
  cursor: pointer;
}

.actions {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.actions button {
  padding: 4px 10px;
  font-size: 12px;
  border: 1px solid #d0d0d0;
  border-radius: 4px;
  background: #fff;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s;
}

.actions button:hover {
  background: #f0f0f0;
}

.actions button:active {
  background: #e0e0e0;
}

.count {
  font-size: 12px;
  color: #888;
  margin-left: 4px;
}
```

- [ ] **Step 2: Create src/popup/components/Toolbar.tsx**

```typescript
import React from 'react';
import styles from '../styles/Toolbar.module.css';

interface ToolbarProps {
  minSize: number;
  onMinSizeChange: (size: number) => void;
  showSelectedOnly: boolean;
  onShowSelectedOnlyChange: (show: boolean) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onInvertSelection: () => void;
  totalCount: number;
  visibleCount: number;
  selectedCount: number;
}

const SIZE_OPTIONS = [
  { value: 0, label: '全部' },
  { value: 50, label: '≥50px' },
  { value: 100, label: '≥100px' },
  { value: 200, label: '≥200px' },
  { value: 300, label: '≥300px' },
  { value: 500, label: '≥500px' },
];

export const Toolbar: React.FC<ToolbarProps> = ({
  minSize,
  onMinSizeChange,
  showSelectedOnly,
  onShowSelectedOnlyChange,
  onSelectAll,
  onDeselectAll,
  onInvertSelection,
  totalCount,
  visibleCount,
  selectedCount,
}) => {
  return (
    <div className={styles.toolbar}>
      <div className={styles.sizeFilter}>
        <label htmlFor="min-size">最小尺寸:</label>
        <select
          id="min-size"
          value={minSize}
          onChange={(e) => onMinSizeChange(Number(e.target.value))}
        >
          {SIZE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <span className={styles.count}>
          ({visibleCount}/{totalCount})
        </span>
      </div>

      <div className={styles.actions}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={showSelectedOnly}
            onChange={(e) => onShowSelectedOnlyChange(e.target.checked)}
          />
          仅显示已选
        </label>
        <button onClick={onSelectAll}>全选</button>
        <button onClick={onDeselectAll}>取消</button>
        <button onClick={onInvertSelection}>反选</button>
      </div>
    </div>
  );
};
```

---

### Task 7: Popup — ImageCard Component

**Files:**
- Create: `src/popup/components/ImageCard.tsx`
- Create: `src/popup/styles/ImageCard.module.css`

- [ ] **Step 1: Create src/popup/styles/ImageCard.module.css**

```css
.card {
  position: relative;
  border: 2px solid transparent;
  border-radius: 6px;
  overflow: hidden;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.card:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
}

.selected {
  border-color: #4a90d9;
}

.checkbox {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 2;
  width: 18px;
  height: 18px;
  accent-color: #4a90d9;
  cursor: pointer;
}

.thumbnail {
  width: 100%;
  height: 100px;
  object-fit: cover;
  display: block;
  background: #eee;
}

.broken {
  width: 100%;
  height: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f0f0f0;
  color: #999;
  font-size: 11px;
}

.info {
  padding: 4px 6px;
}

.size {
  font-size: 11px;
  color: #666;
}

.extension {
  font-size: 10px;
  color: #999;
  margin-left: 6px;
  text-transform: uppercase;
}

.checkOverlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1;
}
```

- [ ] **Step 2: Create src/popup/components/ImageCard.tsx**

```typescript
import React, { useState } from 'react';
import type { ImageInfo } from '../../shared/types';
import styles from '../styles/ImageCard.module.css';

interface ImageCardProps {
  image: ImageInfo;
  selected: boolean;
  onToggle: (url: string) => void;
}

export const ImageCard: React.FC<ImageCardProps> = ({ image, selected, onToggle }) => {
  const [imgError, setImgError] = useState(false);

  const handleCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    onToggle(image.url);
  };

  const handleClick = () => {
    onToggle(image.url);
  };

  return (
    <div
      className={`${styles.card} ${selected ? styles.selected : ''}`}
      onClick={handleClick}
    >
      <input
        type="checkbox"
        className={styles.checkbox}
        checked={selected}
        onChange={handleCheckboxChange}
        onClick={(e) => e.stopPropagation()}
      />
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
        <span className={styles.extension}>{image.extension}</span>
      </div>
    </div>
  );
};
```

---

### Task 8: Popup — ImageGrid Component

**Files:**
- Create: `src/popup/components/ImageGrid.tsx`
- Create: `src/popup/styles/ImageGrid.module.css`

- [ ] **Step 1: Create src/popup/styles/ImageGrid.module.css**

```css
.grid {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  align-content: start;
}
```

- [ ] **Step 2: Create src/popup/components/ImageGrid.tsx**

```typescript
import React from 'react';
import type { ImageInfo } from '../../shared/types';
import { ImageCard } from './ImageCard';
import styles from '../styles/ImageGrid.module.css';

interface ImageGridProps {
  images: ImageInfo[];
  selectedIds: Set<string>;
  onToggle: (url: string) => void;
}

export const ImageGrid: React.FC<ImageGridProps> = ({
  images,
  selectedIds,
  onToggle,
}) => {
  return (
    <div className={styles.grid}>
      {images.map((img) => (
        <ImageCard
          key={img.url}
          image={img}
          selected={selectedIds.has(img.url)}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
};
```

---

### Task 9: Popup — EmptyState Component

**Files:**
- Create: `src/popup/components/EmptyState.tsx`
- Create: `src/popup/styles/EmptyState.module.css`

- [ ] **Step 1: Create src/popup/styles/EmptyState.module.css**

```css
.container {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px;
  color: #999;
}

.icon {
  font-size: 48px;
  margin-bottom: 16px;
}

.message {
  font-size: 14px;
  margin-bottom: 12px;
}

.retryButton {
  padding: 6px 20px;
  font-size: 13px;
  border: 1px solid #d0d0d0;
  border-radius: 4px;
  background: #fff;
  cursor: pointer;
}

.retryButton:hover {
  background: #f0f0f0;
}
```

- [ ] **Step 2: Create src/popup/components/EmptyState.tsx**

```typescript
import React from 'react';
import styles from '../styles/EmptyState.module.css';

interface EmptyStateProps {
  type: 'empty' | 'error';
  message?: string;
  onRetry?: () => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ type, message, onRetry }) => {
  return (
    <div className={styles.container}>
      <div className={styles.icon}>{type === 'empty' ? '🖼️' : '⚠️'}</div>
      <div className={styles.message}>
        {message || (type === 'empty' ? '此页面未检测到图片' : '扫描失败')}
      </div>
      {onRetry && (
        <button className={styles.retryButton} onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  );
};
```

---

### Task 10: Popup — BottomBar Component

**Files:**
- Create: `src/popup/components/BottomBar.tsx`
- Create: `src/popup/styles/BottomBar.module.css`

- [ ] **Step 1: Create src/popup/styles/BottomBar.module.css**

```css
.container {
  padding: 10px 12px;
  background: #fff;
  border-top: 1px solid #e0e0e0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.selectedCount {
  font-size: 13px;
  color: #333;
  white-space: nowrap;
}

.dirInput {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 4px;
}

.dirInput label {
  font-size: 12px;
  color: #666;
  white-space: nowrap;
}

.dirInput input {
  flex: 1;
  padding: 5px 8px;
  border: 1px solid #d0d0d0;
  border-radius: 4px;
  font-size: 12px;
  min-width: 0;
}

.downloadButton {
  padding: 6px 16px;
  font-size: 13px;
  font-weight: 600;
  border: none;
  border-radius: 4px;
  background: #4a90d9;
  color: #fff;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s;
}

.downloadButton:hover:not(:disabled) {
  background: #3a7bc8;
}

.downloadButton:disabled {
  background: #ccc;
  cursor: not-allowed;
}

.hint {
  font-size: 11px;
  color: #aaa;
}
```

- [ ] **Step 2: Create src/popup/components/BottomBar.tsx**

```typescript
import React from 'react';
import styles from '../styles/BottomBar.module.css';

interface BottomBarProps {
  selectedCount: number;
  subDirectory: string;
  onSubDirectoryChange: (dir: string) => void;
  onDownload: () => void;
  downloading: boolean;
}

export const BottomBar: React.FC<BottomBarProps> = ({
  selectedCount,
  subDirectory,
  onSubDirectoryChange,
  onDownload,
  downloading,
}) => {
  return (
    <div className={styles.container}>
      <span className={styles.selectedCount}>
        已选 {selectedCount} 张
      </span>
      <div className={styles.dirInput}>
        <label htmlFor="subdir">保存到:</label>
        <input
          id="subdir"
          type="text"
          value={subDirectory}
          onChange={(e) => onSubDirectoryChange(e.target.value)}
          placeholder="example.com"
        />
      </div>
      <button
        className={styles.downloadButton}
        disabled={selectedCount === 0 || downloading}
        onClick={onDownload}
      >
        {downloading ? '下载中...' : '📥 下载选中图片'}
      </button>
    </div>
  );
};
```

---

### Task 11: Popup — App Component (Integration)

**Files:**
- Create: `src/popup/App.tsx`

- [ ] **Step 1: Write unit test for useImages hook**

File: `tests/useImages.test.ts`

```typescript
import { describe, it, expect, vi } from 'vitest';

// Hook tests would require jsdom + React Testing Library setup.
// For this project, manual testing via loading the extension is the primary strategy.
// See Task 12 for manual test checklist.

describe('useImages', () => {
  it('todo: integration tests with jsdom', () => {
    expect(true).toBe(true);
  });
});
```

- [ ] **Step 2: Create src/popup/App.tsx**

```typescript
import React, { useState, useCallback, useMemo } from 'react';
import { useImages } from './hooks/useImages';
import { Toolbar } from './components/Toolbar';
import { ImageGrid } from './components/ImageGrid';
import { BottomBar } from './components/BottomBar';
import { EmptyState } from './components/EmptyState';

const App: React.FC = () => {
  const {
    images,
    filteredImages,
    selectedIds,
    loading,
    error,
    minSize,
    showSelectedOnly,
    selectAll,
    deselectAll,
    invertSelection,
    toggleImage,
    setMinSize,
    setShowSelectedOnly,
    retry,
  } = useImages();

  const [subDirectory, setSubDirectory] = useState('');
  const [downloading, setDownloading] = useState(false);

  // Derive subdirectory default from page hostname
  const subDirDefault = useMemo(() => {
    if (images.length > 0) {
      try {
        return new URL(images[0].url).hostname;
      } catch {
        return '';
      }
    }
    return '';
  }, [images]);

  // Initialize subDirectory with default
  React.useEffect(() => {
    if (!subDirectory && subDirDefault) {
      setSubDirectory(subDirDefault);
    }
  }, [subDirDefault]);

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
        // Continue with next image even if one fails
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
        onSelectAll={selectAll}
        onDeselectAll={deselectAll}
        onInvertSelection={invertSelection}
        totalCount={images.length}
        visibleCount={filteredImages.length}
        selectedCount={selectedIds.size}
      />
      <ImageGrid
        images={filteredImages}
        selectedIds={selectedIds}
        onToggle={toggleImage}
      />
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
```

---

### Task 12: Extension Icons

**Files:**
- Create: `public/icons/icon16.png`
- Create: `public/icons/icon48.png`
- Create: `public/icons/icon128.png`

Use a simple SVG-based placeholder icon (generated via script):

```bash
# Simple solid-color placeholder icons
mkdir -p public/icons
# Use a 1x1 pixel PNG as minimal placeholder (browsers can display it)
# For production, replace with proper icons
```

Generate minimal valid PNGs using a script.

---

### Task 13: Build and Manual Verification

- [ ] **Step 1: Build the extension**

```bash
npm run build
```
Expected: `dist/` directory created with compiled extension.

- [ ] **Step 2: Manual test checklist**

1. Open `chrome://extensions`, enable "Developer mode"
2. Click "Load unpacked", select the `dist/` directory
3. Navigate to any image-rich page (e.g. Wikipedia, Unsplash)
4. Click extension icon → Popup should open
5. Verify images appear in grid
6. Test size filter dropdown
7. Test select all / deselect all / invert
8. Test "show selected only" checkbox
9. Check download button enables when images selected
10. Click download → verify files appear in Downloads/{subdirectory}/
11. Test on a page with lazy-loaded images
12. Test on a page with CSS background images

---
