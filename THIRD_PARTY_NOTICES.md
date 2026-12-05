# 第三方组件与许可

Apache-2.0 仅适用于本项目有权许可的原创代码。以下组件仍按自己的许可提供，项目不替换上游版权或许可。`licenses/` 保留随附文本；`package-lock.json` 固定 npm 依赖。通过包管理器取得的组件，其原始许可证也应保留。

| 组件 | 作用 | 许可 / 来源 |
| --- | --- | --- |
| Node.js | 本机 JavaScript 运行时 | Node.js / 随附第三方许可，https://nodejs.org/ |
| Tiptap / ProseMirror | 私密文本富文本编辑 | MIT，https://github.com/ueberdosis/tiptap 、https://prosemirror.net/ |
| ImapFlow | 邮箱协议访问 | MIT，https://github.com/postalsys/imapflow |
| html-to-text | 邮件文本整理 | MIT，https://github.com/html-to-text/node-html-to-text |
| PDFKit / Fontkit | PDF 与字体处理 | MIT，https://github.com/foliojs/pdfkit 、https://github.com/foliojs/fontkit |
| QRCode 及 npm 间接依赖 | 依赖树中的通用库 | 按各自包内许可，见锁文件与 licenses/npm/ |
| Python3.12 | 可选音频进程 | PSF 及随附许可，https://www.python.org/ |
| PyAV16.1.0 | 音频解码与转换 | BSD-3-Clause，https://github.com/PyAV-Org/PyAV |
| FFmpeg（PyAV wheels 携带） | 音视频动态库 | 按 wheel 实际构建许可；常见 LGPL 构建，保留其 notices；https://github.com/PyAV-Org/pyav-wheels 、https://ffmpeg.org/download.html |
| Noto Sans SC | 中文 PDF 字体 | SIL Open Font License1.1，字体原文件与 OFL 随附；https://github.com/notofonts/noto-cjk |
| WebView2 SDK1.0.2903.40 | Windows 嵌入窗口 | Microsoft WebView2 SDK 原许可，https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2903.40 |
| Microsoft.Diagnostics.Tracing.TraceEvent | Windows 网络事件采样 | 上游许可随附，https://github.com/microsoft/perfview |
| System.Runtime.CompilerServices.Unsafe | .NET 运行依赖 | 原包许可，https://www.nuget.org/packages/System.Runtime.CompilerServices.Unsafe |
| WeFlow v6.0.0 | 已授权微信本机读取适配 | Unlicense，https://github.com/334456777/WeFlow |
| esbuild / jsdom | 开发构建与回归 | MIT，开发依赖；不代表已完成所有浏览器或硬件实机测试 |

预编译 `public/vault-links.js` 包含富文本组件；对应入口源码在 `src/vault-editor-entry.mjs`，重建命令见 package.json。许可文本随组件保留。

## 音频运行时说明

源码仓库不包含完整 Python、PyAV wheels 或语音模型。官方发行版中的 PyAV16.1.0 来自对应 PyPI wheel；Python、PyAV 与动态库原文件应配套使用。PyAV 源码发行可从 https://pypi.org/project/av/16.1.0/#files 取得；FFmpeg源码和构建说明见上述官方项目。衍生发行者应检查自己使用的具体构建选项及对应源码义务，不能假定所有 FFmpeg 构建使用相同许可。

## 维护说明

更新依赖时同时核对许可证、锁文件、二进制来源与哈希。不要从其他商业软件安装目录中抽取未经许可的资源用于公开发行。作者私有版的模型与资源不会因为本项目开源而自动获得再分发许可。
