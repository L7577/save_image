# Image Downloader

一个 Chrome 浏览器扩展，用于一键提取和下载网页上的图片。自动识别 CDN 缩略图并推导源图地址，支持批量下载。

## 功能

- **智能源图推导** — 自动识别 B站/微博/阿里云OSS/腾讯云COS 等 CDN 的缩略图 URL，推导出原始大图地址
- **七道全网扫描** — DOM 图片、CSS 背景图、懒加载图、`<picture>` 元素、`<meta>` 标签、`<script>` JSON、Performance API
- **一键过滤源图** — `📷 仅显示源图` 开关，过滤掉所有缩略图，只保留原始大图
- **弹窗内预览** — 点击缩略图在弹窗内看大图，支持 ESC 关闭
- **批量下载** — 多选图片，按站点名自动创建子目录保存
- **后台网络监听** — Service Worker 持续记录页面加载过的所有图片请求（含 JS 动态加载的）

## 安装

```bash
# 构建
docker run --rm -v $(pwd):/app -w /app node:20-alpine sh -c "npm install && npm run build"
```

然后在 Chrome 中加载：

1. 打开 `chrome://extensions`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」
4. 选择 `dist/` 目录

## 使用

1. 打开任意包含图片的网页
2. 点击浏览器工具栏的扩展图标
3. 弹窗展示所有检测到的图片
4. 默认显示**源图**（取消勾选「仅显示源图」可查看全部）
5. 勾选需要下载的图片
6. 底部输入子目录名 → 点击「📥 下载选中图片」
7. 图片保存到 `浏览器默认下载目录/{子目录}/`

### 图片卡片操作

| 操作 | 效果 |
|------|------|
| 点击卡片 | 弹窗内大图预览 |
| 双击卡片 | 快速勾选/取消 |
| 点复选框 | 勾选/取消 |
| ESC | 关闭预览 |
| 预览中「在新标签打开」 | 浏览器新标签打开原图 |

## 源图推导规则

对于带 CDN 处理标记的缩略图 URL，自动去掉处理参数得到源图：

| 平台 | 缩略图格式 | 推导结果 |
|------|-----------|---------|
| B站 | `xxx.jpg@264w_264h.avif` | `xxx.jpg` |
| 微博 | `xxx.jpg!small` | `xxx.jpg` |
| 阿里云 OSS | `xxx.jpg?x-oss-process=image/resize,w_400` | `xxx.jpg` |
| 腾讯云 COS | `xxx.jpg?imageView2/1/w/400/h/300` | `xxx.jpg` |
| 通用 | `xxx_400x300.jpg` | `xxx.jpg` |

> **注意**：源图 URL 是动态生成（非静态存在于 DOM 中）的网站，插件无法自动获取，需要在网页上点击触发后由后台 Service Worker 捕获。

## 技术栈

| 层 | 技术 |
|---|------|
| Popup UI | React 18 + TypeScript |
| 构建 | Vite + @crxjs/vite-plugin |
| Content Script | TypeScript（通过 executeScript 注入） |
| 后台 | Service Worker（MV3） |
| 样式 | CSS Modules |

## 权限说明

| 权限 | 用途 |
|------|------|
| `downloads` | 保存图片到本地 |
| `activeTab` | 访问当前标签页抓取图片 |
| `scripting` | 注入扫描脚本到页面 |
| `webRequest` | 后台监听图片网络请求 |
| `<all_urls>` | 监听所有网站的图片请求 |

## 开发

```bash
# 安装依赖（需要 Node.js 或 Docker）
docker run --rm -v $(pwd):/app -w /app node:20-alpine sh -c "npm install"

# 构建
docker run --rm -v $(pwd):/app -w /app node:20-alpine sh -c "npm run build"

# 构建后在 chrome://extensions 刷新插件即可
```
