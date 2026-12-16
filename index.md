# Privacy Policy for Web to PDF Exporter

**Effective Date:** December 2026

Web to PDF Exporter ("the Extension") is a free browser extension built to convert webpages into vector PDF files locally on your device. Your privacy is fundamental to how this Extension is designed.

## 1. Data Collection and Usage
**We do not collect, transmit, store, or sell any personal data, browsing history, URLs, or webpage content.**
* All webpage rendering, layout adjustments, and PDF generation take place locally inside your browser.
* The Extension uses no external servers, third-party analytics, tracking scripts, or advertising SDKs.

## 2. Browser Permissions Explained
The Extension requests only the minimum browser permissions required to function:
* **`activeTab`:** Used strictly when you click the export button or press the `Alt+Shift+P` shortcut, solely to read the active tab's ID, title (for the default PDF filename), and URL (to verify it is an exportable webpage).
* **`contextMenus`:** Used only to register quick-export options (single-page long-image export / paginated export) in the webpage right-click menu. No page data is read until you click one of these options.
* **`debugger`:** Used temporarily and strictly on-demand during export to invoke Chrome DevTools Protocol commands (`Emulation.setEmulatedMedia`, `Runtime.evaluate`, `Emulation.setDeviceMetricsOverride`, `Emulation.clearDeviceMetricsOverride`, `Page.printToPDF`, `IO.read`, and `IO.close`) so the page can be prepared, rendered as a full-layout vector PDF, and its stream read. The debugger is detached as soon as rendering and page cleanup finish.
* **`downloads`:** Used solely to save the locally generated `.pdf` file to your computer via Chrome's download manager.
* **`offscreen`:** Used only to create a temporary offscreen document locally (`offscreen.html` / `offscreen.js`) that decodes the streamed PDF binary chunks as they arrive, assembles them into a local Blob URL for `chrome.downloads` to save, and releases that URL when the download finishes or after a bounded timeout. It makes no network requests and performs no external data transfer.
* **`storage`:** Used via `chrome.storage.sync` to remember your local interface preferences (language, paper size, margins, scale, and layout toggles) across sessions. `chrome.storage.session` temporarily stores a download ID and its local Blob URL so pending Blob URLs can be released even if the Service Worker is suspended; those records are removed when the download completes or is interrupted.

## 3. Data Sharing and Disclosure
Because no user data is collected or transmitted off your device, no user data is shared with or disclosed to any third parties.

## 4. Changes to This Policy
If future updates introduce any changes to how the Extension handles data or permissions, this Privacy Policy will be updated accordingly with a revised effective date.

## 5. Contact
If you have any questions about this Privacy Policy or the Extension, please contact the developer at: jiujingkrisfan@gmail.com.
