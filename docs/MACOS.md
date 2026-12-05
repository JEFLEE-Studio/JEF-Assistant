# JEF Assistant macOS 预览版

JEF Assistant 把电脑状态、邮箱、待办、会议和本机加密资料放在同一个工作界面。Mac 版使用菜单栏应用启动本机服务，并在默认浏览器中打开。macOS 和 Windows 共用 GitHub 仓库及问题反馈入口。

## 下载与启动

1. 打开苹果菜单 →「关于本机」。显示 **Apple M 系列芯片**时下载 `macos-arm64.zip`，显示 **Intel** 处理器时下载 `macos-x64.zip`。要求 macOS 13.5 或更新版本。
2. 从此发行页下载 ZIP 和 `SHA256SUMS-macOS.txt`，在终端用 `shasum -a 256 <ZIP路径>` 核对文件。解压后把 `JEF Assistant.app` 拖到「应用程序」。
3. 双击应用。菜单栏出现「JEF」，默认浏览器打开 `http://127.0.0.1:4783/`。通过菜单栏「JEF」重新打开面板或退出程序。关闭浏览器标签后，本机服务继续运行，直至从菜单栏退出。
4. 当前预览包采用临时签名，尚未通过 Apple 公证。若 macOS 阻止打开，请核对发行来源和哈希。公司或学校管理的设备可能禁止运行未公证应用。

[下载 Windows x64 v1.22.0](https://github.com/JEFLEE-Studio/JEF-Assistant/releases/tag/v1.22.0)

## 功能与系统差异

| 功能 | macOS 预览版 |
| --- | --- |
| 本机监控 | CPU 使用率、内存、磁盘容量、主要物理网卡流量、电池电量与电源状态。GPU、温度、风扇、功率、逐应用排行及磁盘读写速率暂未适配。 |
| API 用量、邮箱 | 自行配置账号后可使用。保存的凭证由 macOS 钥匙串中的密钥加密，首次使用可能有系统授权提示。 |
| 待办事项 | 查看、编辑和导入任务。Windows 桌面提醒组件暂未移植到 Mac。 |
| 录音纪要 | 在浏览器允许麦克风后录音，支持导入、播放及原始音频导出、纪要和 PDF。建议使用当前版本的 Chrome 或 Edge。音频转换和云转写预处理需要自行安装下述音频组件。本地语音和说话人模型暂未附包。 |
| 每日瞭望 | 支持联网查看和刷新新闻。 |
| 私密资料 | 本机加密、离线恢复、锁定与 `.JEF` 导入导出。需要已登录的图形桌面会话。锁屏监测不可用时会拒绝解锁。 |
| 微信管理 | macOS 暂不支持本机微信连接、会话读取和分析。作者私有的微信备份功能也不在任何公开版中。 |

## 数据、迁移与更新

Mac 数据位于 `~/Library/Application Support/JEF Assistant/`。其中含使用数据及录音，请妥善保存。加密的私密资料可在 Windows 导出 `.JEF`，随后在 Mac 中用相应密码导入。邮箱等登录凭证需要重新登录。移动应用文件前，从菜单栏退出程序。

使用右下角「版本与更新 → 检查更新」。Mac 从 GitHub 检查适合当前芯片的发行包，下载后退出应用并替换 `.app`。每版本首次使用会显示更新说明，确认后不重复。Windows 版继续使用服务器签名更新。

## 可选音频组件

安装 Python 3.12 后，在终端执行下面两行，再从菜单栏退出并重新打开小工具。组件用于音频转换和云转写预处理。云服务需要自行配置，可能产生费用。

```bash
python3.12 -m venv "$HOME/Library/Application Support/JEF Assistant/audio-runtime"
"$HOME/Library/Application Support/JEF Assistant/audio-runtime/bin/python3" -m pip install 'av==16.1.0'
```

## 开发构建

在相应架构的 Mac 上安装 Node.js 24 和 Xcode Command Line Tools，运行 `npm ci`，再执行 `bash packaging/macos/build.sh`。脚本编译菜单栏程序，准备独立运行环境，验证签名和本机启动，生成 ZIP 与校验文件。包使用临时签名。源码模式如需钥匙串与锁屏监测，将编译好的菜单栏程序复制到源码目录 `build/jef-macos-helper`。

公开版采用 Apache 2.0。隐私政策、贡献指南及第三方许可见项目主页。
