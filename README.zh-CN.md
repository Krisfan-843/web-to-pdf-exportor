# 网页导出为 PDF (Web to PDF Exporter)

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-安装扩展程序-4285F4?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/icdemfmlmldinejhhcaagpplgnlkploi)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-34A853)](https://developer.chrome.com/docs/extensions/mv3/)
[![Privacy](https://img.shields.io/badge/Privacy-纯本地运行-lightgrey)](https://krisfan-843.github.io/web-to-pdf-exportor/)

[English](./README.md) | **简体中文**

---

**网页导出为 PDF（Web to PDF Exporter）** 是一款免费、开源的 Chrome 浏览器扩展（Manifest V3），可在本地将当前网页无损转换为可复制、可搜索的**矢量 PDF** 文件——无导出次数限制、无水印，且所有处理均在本地浏览器完成。

👉 **[前往 Chrome 网上应用店安装](https://chromewebstore.google.com/detail/icdemfmlmldinejhhcaagpplgnlkploi)**

## 核心功能
- **原生矢量 PDF 引擎：** 调用 Chromium 底层打印渲染引擎生成矢量 PDF，而非整页截图，导出的文字支持自由选中、复制与全文搜索，任意放大依然清晰。
- **双模式排版导出：**
  - **网页单页长图模式：** 将整张长网页导出为连续的单页 PDF，避免分页截断正文或代码块；导出前自动触发懒加载图片并临时展开内嵌滚动容器，渲染完成后立即恢复原页面结构。
  - **标准分页打印模式：** 支持自定义纸张尺寸（A4、Letter、Legal 等）、纵横向切换、页边距、缩放比例以及页眉页脚开关。
- **快捷键一键导出：** 支持使用 `Alt + Shift + P`（macOS 为 `Option + Shift + P`）按照上次保存的偏好设置快速导出当前网页。
- **支持 11 种界面语言：** 内置简体中文、繁体中文、英语、日语、韩语、法语、德语、西班牙语、葡萄牙语、俄语与阿拉伯语界面适配。
- **纯本地运行、零数据收集：** 所有页面渲染与 PDF 文件生成均在本地设备完成，不连接任何外部统计或第三方服务器。

## 权限透明说明：为何需要 `debugger` 权限？
为打消用户对 `debugger` 权限的顾虑，本扩展已在当前仓库公开全部源码供审计：
- **严格按需触发：** 仅在用户主动点击导出按钮或按下快捷键时临时附加到当前标签页，渲染结束后在 `finally` 代码块中立即断开调试连接（`detach`）。
- **协议调用透明：** 仅使用 `Emulation.setEmulatedMedia`、`Runtime.evaluate`、`Emulation.setDeviceMetricsOverride`、`Emulation.clearDeviceMetricsOverride`、`Page.printToPDF`、`IO.read` 与 `IO.close` 这组 Chrome DevTools 协议指令，分别用于保留屏幕样式、检查与准备布局、临时撑高并恢复内部滚动视口、渲染 PDF 以及流式读取产物。
- **离屏安全保存：** 通过 `offscreen.js` 在本地逐块解码 PDF 数据并调用 `chrome.downloads` 保存 `.pdf` 文件。下载期间仅在 `chrome.storage.session` 中保存临时下载记录，完成或中断后立即清理；不读取或上传任何浏览数据。

## 安装方式
1. **商店正式版（推荐）：** 访问 [Chrome 网上应用店详情页](https://chromewebstore.google.com/detail/icdemfmlmldinejhhcaagpplgnlkploi) 一键安装。
2. **本地源码加载：**
   - 克隆或下载本仓库源码到本地。
   - 在 Chrome 地址栏打开 `chrome://extensions`，开启右上角的 **「开发者模式」**。
   - 点击 **「加载已解压的扩展程序」** 并选择本项目文件夹即可。

## 自动化测试
需要 Node.js 22 或更高版本。本项目要求 Chrome 116+，测试脚本会加载真实的 Chrome 扩展并校验导出的 PDF。

```bash
npm ci
npm run test:install-browser   # 下载 Chrome for Testing 到 .cache/chrome
npm run lint
npm test
```

如果本机已有 Chrome for Testing / Chromium，也可以通过 `CHROME_PATH` 指定可执行文件，无需运行 `test:install-browser`。集成测试覆盖单页高度、自动分段中的大卡片/长表格/大图、内部滚动容器、懒加载、固定/粘性布局、CDP 与清理失败、Blob URL 生命周期、跨域/构造样式表与伪元素视口单位、开放 Shadow DOM 以及内联样式恢复；离屏文档另有独立协议与定时回收单测。

## 隐私权政策
完整隐私声明请查阅：[https://krisfan-843.github.io/web-to-pdf-exportor/](https://krisfan-843.github.io/web-to-pdf-exportor/)
