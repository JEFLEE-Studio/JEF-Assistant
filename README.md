# JEF Assistant

**面向 Windows 与 macOS 的本地优先桌面助理：把电脑状态、邮件、待办、会议和重要资料放在一个清楚的工作界面中。**

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
[![Platform: Windows 10/11 x64](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4.svg)](#系统要求)

[下载 macOS 版](https://github.com/JEFLEE-Studio/JEF-Assistant/releases/latest) · [下载 Windows 版](https://github.com/JEFLEE-Studio/JEF-Assistant/releases/tag/v1.22.0) · [产品网站](http://159.75.170.140/) · [使用说明](docs/USER_GUIDE.md) · [问题反馈](https://github.com/JEFLEE-Studio/JEF-Assistant/issues)

> JEF Assistant is a local-first Windows and macOS productivity companion. This repository contains the public edition only. The author's private WeChat backup/export system and all personal data are excluded. Application code is Apache-2.0; third-party components retain their own licenses.

![JEF Assistant 界面示意，合成演示数据](docs/images/overview.png)

## 项目定位

JEF Assistant 起源于日常办公中的具体需求：查看电脑是否忙碌、把邮件与聊天中的事情变成待办、整理会议内容，以及妥善保存重要的私密文本。它由本机服务和浏览器界面组成，支持 Windows 桌面窗口及 macOS 菜单栏入口，不需要先部署个人服务器才能使用基本功能。

这是持续迭代的公开版。macOS 通过 GitHub 发布，Windows GitHub 安装包目前为预览版。各平台的功能、验证范围和安装条件见下方说明。请保留重要数据的独立备份。

## 功能范围

| 模块 | 可以做什么 | 使用前提 / 边界 |
| --- | --- | --- |
| 本机监控 | CPU、GPU、内存、网络、磁盘、电池、应用占用与趋势 | 数据依赖系统、驱动和传感器；缺失时显示 `--`，不模拟数据 |
| API 用量 | 查看支持的服务账号余额、Token、费用及使用排名 | 需要用户自行连接支持的账号；不是通用供应商账单平台 |
| 邮箱 | 同步、阅读、搜索、分类和整理邮件 | 需要邮箱授权；真实移动邮件会改变邮箱文件夹，请核对确认 |
| 待办事项 | 管理手动任务，以及经确认从其他模块导入的任务 | AI 结果需要人工核对负责人、日期与事实 |
| 微信管理 | 在获得授权的本机账号与会话范围内读取和分析，辅助提取待办 | 依赖兼容的第三方读取组件；微信版本变化可能影响连接 |
| 录音纪要 | 录音、导入音频、播放、音频导出/转换、配置云转写、整理纪要/行动项/思维导图、PDF 导出 | 云服务和模型自行配置，可能收费；当前发行包不附本地 ASR 和说话人模型 |
| 每日瞭望 | 查看和刷新新闻，选择相应内容范围 | 需要联网；信息与网络失败状态按实际响应显示 |
| 私密资料 | 密码、公司税务信息、富文本、截图、搜索、加密 `.JEF` 导入导出及明确操作的 TXT 导出 | 仅本机加密；不接入 AI、云备份或网站密码找回 |

### 公开版排除项

**微信聊天备份、自动备份、备份浏览、聊天记录解密导出和对应管理流程不在本仓库及发行包中。**这些功能是作者私有版本的功能，不通过隐藏按钮的方式混在公开版里。微信管理所需的读取、分析和加密本机缓存不提供完整聊天备份工作流。第三方读取工具本身的能力以其上游项目为准。

公开版也不包含作者私有版中的相册、电脑清理、电子硬件控制、墨水屏及其他未列出的模块。你的个人资料、录音、聊天、邮箱、账号凭证和发布签名私钥都不会随此仓库提供。

## 系统要求

- Windows 10 / 11，x64。
- macOS 13.5 或更新版本，分别提供 Apple 芯片和 Intel ZIP。系统差异、安装与迁移详见 [macOS 使用说明](docs/MACOS.md)。
- 暂不提供 Linux 或 Windows ARM64 发行包。
- EXE 运行使用 .NET Framework 4.8；嵌入式窗口使用 Microsoft Edge WebView2，缺失时会使用默认浏览器。
- 源码运行推荐 **Node.js 24 LTS**。硬件采样和本机保护依赖 Windows PowerShell 及 Windows API。
- 需要麦克风时由用户自行授权；下载或启动不应自动录音。
- 硬件读数因设备而异；逐应用网络采集可能需要管理员权限。

## 下载并开始使用

Mac 用户请按「关于本机」显示的芯片选择 [macOS 发行包](https://github.com/JEFLEE-Studio/JEF-Assistant/releases)，并参考 [macOS 安装说明](docs/MACOS.md)。以下 EXE 步骤适用于 Windows。

1. 从 [Releases](https://github.com/JEFLEE-Studio/JEF-Assistant/releases) 下载 Windows x64 EXE，或从产品网站下载同版本。
2. 核对发行页的 SHA256，双击 EXE，等待首次展开运行文件。
3. 先查看本机监控，再配置自己需要的邮箱、模型或其他服务。
4. 第一次使用私密资料时创建主密码，并另行保管离线恢复密钥。
5. 每个模块右上角的“说明书”提供具体步骤；托盘菜单可打开窗口或退出。

当前 EXE **没有 Windows Authenticode 代码签名**，可能出现 SmartScreen 提示。应用更新清单的 Ed25519 签名与 Windows 代码签名是两回事。临时产品网站使用 HTTP，**首次下载不具备 HTTPS 的传输保护**；可优先通过 GitHub HTTPS 下载并核对发行页哈希。

## 检查更新与更新说明

右下角 **“版本与更新 → 检查更新”**。Windows 从作者服务器读取签名清单。Mac 查询 GitHub 上适合本机芯片的发行包，下载后退出应用并替换。

- 下载前验证固定公钥、目标地址和版本；下载后验证文件大小与 SHA256。
- 新版本准备好后，可以选择 **“立即更新并重启”**。先停止录音，完成后台任务并保存其他编辑；私密资料编辑会先尝试刷新加密草稿。
- 也可以保留默认的自动下载，下次启动应用更新。不会因为发现新版本就强行退出当前工作。
- 每个版本首次使用时显示随包更新内容；点击“知道了，开始使用”后，该版本不再重复弹出。
- 私有签名密钥不在仓库和软件中。自行发行的分支必须改用自己的服务器和密钥，不能冒充官方更新。

## 数据、隐私与费用

```mermaid
flowchart LR
    U[用户操作] --> L[本机服务与界面]
    L --> V[本机加密私密库]
    L --> M[用户明确配置的邮箱 / 模型服务]
    L -->|检查及下载更新| S[作者更新服务器]
    L -->|仅主动开启后：匿名次数与日期| T[自愿统计]
```

- **私密资料仅本机保存**，不上传主密码、恢复密钥或正文，也不接入 AI。锁屏、闲置超时、重启和监测失败等状态会触发保护。
- `.JEF` 是本工具支持的加密备份格式；TXT 导出是明文，导出后由用户自行保管。
- 邮件、聊天和会议的 AI 分析只使用你配置并选择的服务，内容可能发送给该服务商；阅读对应说明后再使用。
- **使用统计默认关闭**。主动开启后发送随机安装标识、日期及模块次数，保留最近30天；服务端通过离线 IP 库估算国家和省份，不在统计表记录原始 IP。位置可能不准确。
- 网站必要访问日志用于排障和防滥用。匿名统计不是云备份，不会提供私密库密码找回。
- 软件开放源码不代表第三方邮箱、模型、转写或网络服务免费。
- 本机加密不能保证电脑已被恶意软件完全控制后仍绝对安全。

详见 [隐私说明](PRIVACY.md) 与 [安全报告政策](SECURITY.md)。

## 文件保存位置

Mac 版保存在 `~/Library/Application Support/JEF Assistant/`。Windows 发行版存在 D 盘时默认使用 `D:\JEF Assistant Public`；否则使用本用户的 `%LOCALAPPDATA%\JEF-Assistant-Public`。可通过 `PULSE_HOME` 指定桌面数据根目录。

| 位置 | 内容 |
| --- | --- |
| `data/` | 个人配置、加密资料、本机缓存、录音等使用数据；不要提交到 Git |
| `browser/` | 桌面窗口的独立浏览器配置 |
| `versions/` | 解包后的程序版本 |
| `data/updates/` | 下载并验证的更新包与清单 |

源码启动请设置 `PULSE_DATA_DIR` 到独立目录，避免把使用数据写进源码目录。搬移或清理前先正常退出，不直接移动正在写入的数据库或资料。

## 从源码运行

```powershell
git clone https://github.com/JEFLEE-Studio/JEF-Assistant.git
cd JEF-Assistant
npm ci
$env:PULSE_DATA_DIR = Join-Path $env:LOCALAPPDATA 'JEF-Assistant-Dev'
$env:JEF_BACKGROUND_TRAY = '0'
npm start
```

浏览器打开 `http://127.0.0.1:4783/`。个人数据在你指定的 `PULSE_DATA_DIR` 下，**不要指向作者或其他人的实际资料目录**。按 Ctrl+C 结束源码服务。开发服务器仅绑定本机，不建议将此接口直接暴露公网。

微信管理需要额外准备兼容的读取组件；可选音频转换环境和 Windows EXE 构建详见 [构建说明](docs/BUILDING.md)。未安装相关组件时，对应功能会提示未就绪；不要把占位状态理解为已完成连接。

## 项目结构

```text
server.mjs                    本机 HTTP 服务和公开版接口
distribution-runtime.mjs      签名更新、版本说明和自愿统计
distribution-config.json      官方更新地址与公钥（无私钥）
public/                       八模块界面、富文本编辑器和说明书
src/                          业务、加密与 Windows 采样实现
scripts/                      微信首次连接所需的辅助程序
packaging/                    公开版 Windows 桌面外壳与打包源文件
tests/                        适用于公开版的合成数据回归
docs/                         使用、构建、维护和第三方说明
licenses/                     随附第三方许可
```

## 开发与贡献

欢迎提交可复现的问题、文档修正和聚焦的改进。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。测试使用合成资料；不要为了测试调用付费模型、发邮件、移动真实邮件或录制用户麦克风。

```powershell
npm test
```

提交代码时同步更新受影响的说明书与更新日志。请勿提交账号配置、真实聊天、录音、私密文本、`.JEF` 备份、密钥或个人截图。安全问题请遵循 [SECURITY.md](SECURITY.md)，不要把敏感内容贴进公开 Issue。

## 已知限制

- 目前主要在作者的 Windows 环境验证，多品牌、多硬件与不同语言系统仍需要更多实测。
- 本地 ASR 与说话人分离模型没有附在当前公开包中；云转写需要自行配置。
- 微信兼容性随上游组件及微信版本变化；仅在本人或已获得明确授权的账号范围使用。
- 第三方接口可能限流、改变格式或停止服务；失败不代表应重复触发收费分析。
- 更新服务不可用时仍可使用本机功能，之后重试检查；未经签名验证的更新不会安装。
- 当前公开预览版没有 Windows 代码签名，官方临时网站尚未配置域名 HTTPS。

## 许可证与致谢

Copyright 2026 JEFLEE-Studio contributors.

本项目原创代码按 **Apache License 2.0** 发布，详见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。第三方代码、字体、运行时和组件保留原许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。项目名称、标识与上游品牌不代表对衍生产品的背书。

感谢 Node.js、Tiptap / ProseMirror、ImapFlow、PDFKit、PyAV / FFmpeg、Noto Sans SC、Microsoft WebView2 / TraceEvent 及 WeFlow 等上游项目。组件使用范围、获取方式和原始许可见第三方清单。

## v1.28.0 私密文本

阅读模式可选中复制正文、备注和项目简介。点击「编辑」后自动加密保存已有资料，左上角版本号可查看更新记录。

[Windows 下载](http://159.75.170.140/#software) · [使用说明书 PDF](http://159.75.170.140/download/d934b51bab5d4f34a83dba752b2a3553.pdf)

## v1.28.1 私密文本

阅读模式可选中复制正文、备注和项目简介。点击「编辑」后自动加密保存已有资料，左上角版本号可查看更新记录。

[Windows 下载](http://159.75.170.140/#software) · [使用说明书 PDF](http://159.75.170.140/download/d934b51bab5d4f34a83dba752b2a3553.pdf)
