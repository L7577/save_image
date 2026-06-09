# Image Downloader Chrome Extension — Design Spec

## Overview

A Chrome browser extension that extracts images from the current page (including
`<img>` tags, CSS background images, and lazy-loaded images), displays them in a
popup with thumbnail previews, allows multi-select filtering by minimum size,
and downloads selected images into a user-chosen subdirectory.

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                    Chrome Extension                  │
│                                                     │
│  ┌──────────┐    ┌──────────────┐    ┌───────────┐  │
│  │  Popup   │◄──►│   Content    │◄──►│   Page    │  │
│  │ (React)  │    │   Script     │    │   DOM     │  │
│  └────┬─────┘    └──────────────┘    └───────────┘  │
│       │                                              │
│       │  chrome.downloads API                         │
│       ▼                                              │
│  ┌────────────┐                                     │
│  │  Downloads │                                     │
│  │  Directory │                                     │
│  └────────────┘                                     │
└─────────────────────────────────────────────────────┘
```

- **Popup (React + Vite):** UI layer — renders image grid, handles user
  interactions (filter, select, download), communicates with Content Script.
- **Content Script (vanilla JS):** Injected into the active tab. Scans DOM for
  images via `querySelectorAll('img')`, `getComputedStyle` for background
  images, and `data-src`/`data-lazy-src`/`data-srcset` attributes for
  lazy-loaded images. Returns structured image data.
- **No Service Worker:** All operations happen while the popup is open. No
  background persistence needed.

## Data Flow

1. User clicks extension icon → Popup opens.
2. Popup sends `chrome.tabs.sendMessage` to Content Script in the active tab.
3. Content Script scans the page DOM, collects image metadata:
   ```
   { url, naturalWidth, naturalHeight, extension, sourceType }
   ```
4. Popup receives the list, renders thumbnail grid.
5. User applies size filter, multi-selects images.
6. User enters a subdirectory name (default: current page domain).
7. Popup calls `chrome.downloads.download({url, filename})` for each selected
   image, using `filename: "{subdir}/{original_name}.{ext}"`.

## Image Sources Covered

| Source | Detection Method |
|--------|-----------------|
| `<img src>` | `querySelectorAll('img')` → `.src` |
| `<img data-src>` (lazy-load) | `.getAttribute('data-src')` or `data-lazy-src` |
| `<img srcset>` | Parse `srcset` attribute, pick largest candidate |
| `<element style="background-image: url(...)">` | `getComputedStyle(el).backgroundImage`, regex extract URL |
| `<picture><source>` | Parse `<source>` children's `srcset` |

## UI Layout (Popup: 480×600px)

```
┌─────────────────────────────────┐
│  Image Downloader          [×]  │
├─────────────────────────────────┤
│  [🔍 最小尺寸: 100px ▼] [全选]  │
│  [☐ 仅显示已选]  [反选]         │
├─────────────────────────────────┤
│                                 │
│  ┌──────┐  ┌──────┐  ┌──────┐  │
│  │ ☑    │  │ ☐    │  │ ☐    │  │
│  │ img  │  │ img  │  │ img  │  │
│  │300x200│  │800x600│  │150x80│  │
│  │ .jpg  │  │ .png │  │ .webp│  │
│  └──────┘  └──────┘  └──────┘  │
│                                 │
├─────────────────────────────────┤
│  已选 5 张     [📥 下载选中图片] │
└─────────────────────────────────┘
```

### Interactions

| Element | Behavior |
|---------|----------|
| Size filter dropdown | Options: 0/50/100/200/300/500px. Filters out images where both dimensions are below the threshold. |
| Select all | Checks all currently visible (post-filter) images. |
| Invert selection | Toggles each visible image's checked state. |
| Show selected only | Toggle filter to show only checked images. |
| Image card | Click toggles checkbox. Thumbnail loads lazily. |
| Download button | Active only when ≥1 selected. Opens a subdirectory input before downloading. |
| Empty state | Shows "No images detected on this page" when the scan returns zero results. |

### Directory Selection

**Chrome limitation:** `chrome.downloads.download()` always saves to the
browser's default download directory. A native folder picker dialog is not
available from extension popups. The workaround is using the `filename`
parameter to specify a subdirectory relative to the default download folder.

- Default subdirectory: current page's hostname (e.g. `example.com`).
- A text input on the bottom bar lets the user customize the subdirectory name.
- Files saved as: `{subdirectory}/{original_filename}.{ext}`.
- Duplicate filenames are handled by Chrome's built-in dedup (appends ` (1)`).
- User-visible hint: "下载将保存到默认下载目录/{子目录名}"

## Technology Stack

| Layer | Technology |
|-------|-----------|
| Popup UI | React 18 + TypeScript |
| Build | Vite + @crxjs/vite-plugin (or vite-plugin-web-extension) |
| Content Script | TypeScript, compiled to vanilla JS, no framework |
| Styling | CSS Modules or plain CSS (no design-library dependency needed) |
| Manifest | MV3 (`manifest.json` with `action.default_popup`, `content_scripts`) |

## Permissions

```json
{
  "permissions": ["downloads", "activeTab", "scripting"]
}
```

- `downloads` — save files to disk.
- `activeTab` — access the current page for image scanning (no broad host permissions needed).
- `scripting` — inject Content Script programmatically.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Page has zero images | Popup shows "No images detected" empty state. |
| Image URL is blocked (CORS) | Show broken-thumbnail placeholder; still downloadable via `chrome.downloads`. |
| `chrome.downloads` fails | Show per-file error toast; continue with remaining files. |
| Content Script fails to load | Popup shows "Unable to scan this page" with retry button. |
| User closes popup mid-download | Downloads continue in background (Chrome handles this natively). |
| Invalid/relative image URLs | Resolve relative URLs against `document.baseURI` before passing to downloads API. |

## Testing Strategy

| Level | What | Tool |
|-------|------|------|
| Unit | Image URL parsing, size filtering, filename sanitization | Vitest |
| Integration | Content Script → Popup message passing | Vitest + jsdom |
| Manual | Load extension unpacked, test on various sites (static pages, SPAs, lazy-load heavy pages) | chrome://extensions |
| Edge cases | SVG images, base64 data URIs, blob URLs, `<picture>` elements | Manual + unit |

data: URIs and blob: URLs will be supported (Content Script converts to blob, then uses
`URL.createObjectURL` for the download).

## File Structure

```
image_save/
├── public/
│   └── icons/               # Extension icons (16, 48, 128)
├── src/
│   ├── popup/               # React popup UI
│   │   ├── App.tsx
│   │   ├── components/
│   │   │   ├── Toolbar.tsx       # Filter + select controls
│   │   │   ├── ImageGrid.tsx     # Thumbnail grid
│   │   │   ├── ImageCard.tsx     # Single image card
│   │   │   ├── BottomBar.tsx     # Download button + dir input
│   │   │   └── EmptyState.tsx    # Empty state message
│   │   ├── hooks/
│   │   │   └── useImages.ts      # Image fetching + filtering logic
│   │   └── styles/
│   ├── content/             # Content script
│   │   ├── index.ts
│   │   └── imageScanner.ts       # Image extraction logic
│   ├── shared/              # Shared types + utilities
│   │   ├── types.ts
│   │   └── messages.ts           # Message protocol definitions
├── manifest.json              # Chrome extension manifest (MV3)
├── vite.config.ts
├── tsconfig.json
└── package.json
```
