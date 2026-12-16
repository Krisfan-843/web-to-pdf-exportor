# Web to PDF Exporter

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Install_Extension-4285F4?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/icdemfmlmldinejhhcaagpplgnlkploi)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-34A853)](https://developer.chrome.com/docs/extensions/mv3/)
[![Privacy](https://img.shields.io/badge/Privacy-Local_Only-lightgrey)](https://krisfan-843.github.io/web-to-pdf-exportor/)

**English** | [简体中文](./README.zh-CN.md)

---

**Web to PDF Exporter** is a free, open-source Chrome extension (Manifest V3) that converts webpages into crisp, searchable **vector PDF** documents locally inside your browser—with no usage limits, watermarks, or external server uploads.

👉 **[Install from Chrome Web Store](https://chromewebstore.google.com/detail/icdemfmlmldinejhhcaagpplgnlkploi)**

## Key Features
- **True Vector PDF Rendering:** Uses Chromium's native print-to-PDF engine rather than rasterized screenshots, keeping text selectable, searchable, and sharp at any zoom level.
- **Two Flexible Layout Modes:**
  - **Full-Page Single-Sheet Mode:** Exports an entire long webpage as one continuous PDF page without awkward page breaks. Automatically triggers lazy-loaded images and temporarily expands scrollable containers before rendering.
  - **Standard Paginated Mode:** Supports custom paper sizes (A4, Letter, Legal, etc.), portrait/landscape orientation, margins, scaling, and header/footer toggles.
- **Quick Keyboard Shortcut:** Press `Alt + Shift + P` (or `Option + Shift + P` on macOS) to export the active tab immediately using your saved preferences.
- **11 Languages Supported:** Built-in localization for English, Simplified Chinese, Traditional Chinese, Japanese, Korean, French, German, Spanish, Portuguese, Russian, and Arabic.
- **Local & Private:** All DOM preparation, PDF generation, and file downloads happen locally on your device. No analytics, tracking scripts, or external servers are used.

## Transparency: Why `debugger` Permission is Required
Because this extension requests the `debugger` permission, the full source code is published here for public audit:
- **On-Demand Attachment:** The extension attaches to the active tab *only* when you explicitly trigger an export and detaches immediately in a `finally` block once rendering finishes.
- **Audited CDP Commands:** It uses a small set of Chrome DevTools Protocol commands solely for export: `Emulation.setEmulatedMedia`, `Runtime.evaluate`, `Emulation.setDeviceMetricsOverride`, `Emulation.clearDeviceMetricsOverride`, `Page.printToPDF`, `IO.read`, and `IO.close`. They preserve screen styles, inspect and prepare layout, temporarily expand and restore an inner-scroller viewport, render the PDF, and stream the result out of Chromium.
- **Safe Local Download:** Rendered PDF data is decoded chunk-by-chunk in an offscreen document (`offscreen.js`), then saved directly to your computer using `chrome.downloads`. Only temporary download bookkeeping is kept in `chrome.storage.session` and is removed once the download finishes or is interrupted.

## Installation
1. **Recommended:** Install directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/icdemfmlmldinejhhcaagpplgnlkploi).
2. **From Source (Developer Mode):**
  - Clone or download this repository.
  - Open `chrome://extensions` in Chrome and enable **Developer mode** in the top-right corner.
  - Click **Load unpacked** and select the repository folder.

## Project Structure
```text
├── manifest.json       # Extension configuration (Manifest V3)
├── background.js       # Service worker handling CDP orchestration & shortcuts
├── offscreen.html/js   # Offscreen document for reliable PDF blob stream handling
├── popup.html/js     # Toolbar popup UI and export parameter controls
├── shared.js           # Shared configuration defaults and helper utilities
├── _locales/           # Multi-language i18n message bundles (11 languages)
├── icons/              # Extension icons
├── test/               # Real-Chrome integration tests, offscreen unit tests, HTML fixtures
├── scripts/check.mjs   # Local static checks (syntax, manifest, locales, docs, a11y basics)
├── index.md            # Public Privacy Policy hosted via GitHub Pages
├── README.md           # English documentation
└── README.zh-CN.md     # Simplified Chinese documentation
```

## Testing
Requires Node.js 22 or newer.

```bash
npm ci
npm run test:install-browser   # downloads Chrome for Testing into .cache/chrome
npm run lint
npm test
```

Set `CHROME_PATH` instead of running `test:install-browser` if Chrome for Testing or Chromium is already installed. The integration suite loads the unpacked extension into a real Chrome instance and checks exported PDFs with PDF.js; it covers long-page heights, auto-split tables/cards/large images, inner scrollers, lazy images, fixed/sticky layout, CDP and cleanup failures, Blob URL lifecycle, viewport units from cross-origin/adopted stylesheets and pseudo-elements, open shadow roots, and inline-style restoration.

## Privacy Policy
Read the full privacy disclosure at: [https://krisfan-843.github.io/web-to-pdf-exportor/](https://krisfan-843.github.io/web-to-pdf-exportor/)
