# 源码、运行时与 Windows 构建

本仓库是独立的公开版源树，不需要也不应读取作者私有工作目录。构建使用自己的下载缓存和资料目录；输出不能包含个人数据、微信备份系统或签名私钥。

## 开发运行

安装 Node.js 24 LTS 和 Git，在 Windows PowerShell 中执行 README 的 `npm ci` 与 `npm start`。Windows PowerShell、.NET Framework4.8、WebView2 和相应硬件 API 按需使用。

首次运行前设置 `PULSE_DATA_DIR`。源码服务只监听回环地址，默认端口4783。通过环境变量 `PULSE_PORT` 可更换端口；与另一份软件并行时，使用不同端口和数据目录。

## 微信读取组件

公开版的微信管理依赖 WeFlow v6.0.0 的兼容读取组件，上游为 https://github.com/334456777/WeFlow ，许可为 Unlicense。组件原有能力由上游定义；本项目没有发布作者的微信聊天备份、自动备份及聊天解密导出工作流。

官方上游文件：`weflow-v6.0.0-windows-x64.zip`。校验 SHA256：

```text
b1b0218fb0c1403e7144fb89d99af77372ee888b2bd2304643b30a76e1455047
```

源码方式使用首次连接监控时，还需要把当前 Node.js 24 的 node.exe 复制到源码目录的 runtime/node.exe（EXE 打包会自动完成这一步）：

```powershell
New-Item -ItemType Directory -Force runtime | Out-Null
Copy-Item (Get-Command node.exe).Source runtime/node.exe
```

从上游 v6.0.0 Release 获取并验证后，解压到 `vendor/weflow-6.0.0/weflow-v6.0.0-windows-x64/`，其中应有 `weflow.exe` 及原始 LICENSE。不要从未知网盘获取替代组件。源树不把这一可单独获取的二进制存入 Git。

## 可选音频转换运行时

官方预览包包含独立 Python 和 PyAV，仅用于音频转换、播放副本和相应云转写预处理；本地 ASR 与说话人模型不附包。

源码环境可自行准备 Windows x64 Python3.12，复制一个合法取得的可再分发独立解释器到 `.meeting-runtime/python.exe`，安装兼容的 PyAV16.1.0。解释器必须能在没有作者电脑路径的情况下启动，并能执行：

```powershell
.\.meeting-runtime\python.exe -I -c "import av; print(av.__version__)"
```

保留 Python、PyAV 和其 FFmpeg 动态库的原始许可及对应源码获取信息。不要复制带作者绝对路径的 venv，不要把真实录音、模型凭证或使用缓存加入运行时。缺少运行时的源码启动仍可查看各模块，但音频转换等操作会提示未就绪。

`src/meeting-transcription.py` 按固定参数和标准输入调用，默认禁用模型联网获取。自行扩展本地模型前，核对模型权利、许可证、硬件需求和数据边界。

## Windows EXE

公开仓库 `packaging/` 提供桌面外壳、引导程序、网络采样宿主和构建脚本。使用 Windows 的 .NET Framework4.8 C# 编译器。WebView2 SDK、TraceEvent 和 Unsafe 来自其官方 NuGet 发行，保留对应许可；具体固定版本见 THIRD_PARTY_NOTICES.md。

```powershell
npm ci
.\packaging\build-public.ps1 -NodePath (Get-Command node.exe).Source
```

脚本只将明确选择的代码、页面、运行时和依赖放入独立输出目录。原始 EXE 与压缩负载组合后以 SHA256 校验。输出应在自己的测试资料目录中执行 `--self-test --report <文件>`，核对启动、硬件数据、界面和正常退出。未完成的实机测试要写入发行说明，不能宣称已支持所有电脑。

## 自行发行与更新

官方公开配置只有更新服务器地址和 Ed25519 公钥，没有任何签名私钥。自己发行时：

1. 换用自己的更新源与签名密钥，更新 `distribution-config.json`。
2. 按以下字段的确定顺序生成 UTF-8 JSON 并签名：`version, platform, downloadUrl, sha256, size`。平台为 `win32-x64`。
3. 服务端版本清单增加 `signature`（Base64）和发行说明。下载地址需与配置的源同源，路径采用 `/download/<32位小写十六进制>.exe`。
4. 客户端拒绝不正确签名、地址、长度、哈希及降级版本。只有下载验证完成后才能请求重启安装。
5. 私钥只保留在维护者受保护的环境中，不提交 Git，不打包，不发送给客户端。

应用更新签名并不能替代 Windows Authenticode 或第一次下载的 HTTPS。建议自建发行源使用 HTTPS；官方临时 IP 源尚未提供 HTTPS。

## 发布检查

- 合成数据回归和受影响的正常/异常路径通过。
- 来源树和 Git 暂存内容没有私密资料、账号、凭证、录音或作者备份系统。
- 说明书、版本、更新日志、许可证、第三方声明与实际发行一致。
- 运行时和上游组件可溯源，保留许可与所需源码说明。
- 固定哈希；分别验证 GitHub Release 和更新服务器文件。
- 新版本首次使用说明可正常确认，确认后同版本不重复显示。

## macOS

使用 Node.js 24 和 Xcode Command Line Tools，运行 `npm ci` 与 `bash packaging/macos/build.sh`。在两种芯片对应的 GitHub Actions macOS runner 上分别构建、检查并打包。详见 [macOS 使用说明](MACOS.md)。
