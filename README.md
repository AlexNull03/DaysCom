# DaysCom

一个让用户决定何时陪伴、看什么、能做什么的桌面智能体。希望它既能在聊天中记住前情，也能在读书、看视频、浏览网页和安排生活时理解眼前的内容；用户关掉授权后，它应当停下来。

**2026-12-20 · Windows 免安装开发版。** 可使用六个工作台页面、按消息迁移数据、管理来源记忆及主动计划。模型和外部服务需要用户配置。当前测试范围与待验收项见[执行计划](doc/执行计划与验收标准.md)。

## 使用入口

解压开发版 ZIP 后打开其中的 DaysCom.exe，首次启动创建本机用户。左侧切换功能，右侧提供当前场景权限、模型和数据交换。顶栏的 Ctrl K 可搜索页面、会话、配置及操作。两侧栏均可收起，窄屏从顶栏打开抽屉和设置面板。Alt 加左右箭头可在页面与会话间切换，Alt 加上箭头回到上一级，F5 刷新当前内容。

- 阅读支持本地 PDF、图片与 UTF-8 文本。Office 转换需要 LibreOffice 的 soffice 在 PATH 中。扫描页识别依赖 Windows OCR 语言包和本机脚本执行策略。
- 视频支持本地播放、保存画面与导出片段。可选用已声明原生能力的模型处理用户手动选择的媒体文件。
- 浏览器使用独立 Chromium 视图。在右栏选择会话、开启 Browser Use，再在输入栏选择询问执行或自由执行。可按图片说明、链接或截图定位入口，控制条可暂停和终止。
- 日记可按日期浏览及恢复历史修订。日程提醒与主动计划仅在应用运行时检查。主动调用模型会产生供应商费用，请根据需要开启。
- 本地服务支持生成待审代码并写入授权工作区。命令隔离执行、完整 Browser Use、真实供应商端到端能力、安装升级和跨机兼容性仍待验收。

## 从哪里开始

|想了解什么|入口|
|---|---|
|打开应用、聊天、挂载会话、阅读、视频、浏览器、日程和日记的具体操作|[功能描述](doc/功能描述.md)|
|为何选择 Python、React、Electron，谁负责数据、权限与模型|[技术方案书](doc/技术方案书.md)|
|数据结构、状态变化、错误返回、并发与失败恢复|[技术细节书](doc/技术细节书.md)|
|供应商的可用依据、未验证能力及官方资料|[供应商与服务核验](doc/供应商与服务核验.md)|
|下一批做什么、用哪些数据验收、怎样判定不通过|[执行计划与验收标准](doc/执行计划与验收标准.md)|
|未决事项和实际问题|[错误与问题汇报](doc/错误与问题汇报.md)|
|当前进度与协作约束|[总体开发进度](dev_progress/总体开发进度.md) · [AGENTS.md](AGENTS.md)|

## 开发顺序

1. 在全新用户环境里完成配置、会话、真实模型聊天、受控工具和桌面/竖屏布局。
2. 把同一会话带到阅读、视频和浏览器，能引用真实页码、时间和网页，用户可以随时接管。
3. 加入日程、日记、三级记忆、近期状态及受约束的主动行为；验证不同用户的数据不会混用。
4. 做好导入导出、可选语音、安装升级和回归；另行判断安卓迁移的必要性，不把桌面版等同于移动版。

## 开发版运行与验证

在 Windows 安装 Python 3.12（含 Tk 图形组件）和 Node.js 24，从新版仓库根目录运行以下命令。

```powershell
python -m venv .dayscom-venv
.\.dayscom-venv\Scripts\python.exe -m pip install -r service/requirements.txt
npm.cmd ci
npm.cmd run build
npm.cmd start
```

创建本机用户后，从左栏底部打开「设置 → 供应商」。添加供应商，核对服务地址，再通过本机窗口录入 API Key。获取模型列表或手填模型标识后，可为模型设置展示名。进入「模型与用途」选择主对话、搜索和媒体默认模型并勾选快捷候选。输入框里的「模型」用于切换当前对话模型。MinerU 等外部服务在「设置 → 解析与搜索」。询问执行会逐项展示提交请求。选择自由执行并确认风险后，当前会话可直接向配置的服务发送已授权资料，并可覆盖、移动或永久删除工作区文件。切换会话后的新消息恢复禁止执行。

右栏「当前场景」用于查看会话关联、模型和权限。文件与语音任务、工具记录和数据导入导出集中在顶栏「操作」，也可按 Ctrl K 查找。

```powershell
$env:PYTHONPATH = 'service'
.\.dayscom-venv\Scripts\python.exe -m unittest discover -s tests -v
npm.cmd test
npm.cmd run test:desktop
```

桌面测试启动独立的本机测试服务和临时用户库。布局与错误截图在本机 `test-results/desktop/`。应用无法连接后端时，先检查 `.dayscom-venv` 的 Python 和依赖，并重新运行构建。默认用户数据由 Electron 写入本机应用数据目录下的 `profiles-v1/`。

## 构建免安装开发版

当前开发版为 **0.1.10**（历史版本跳过 0.1.4），保留既有发行包。详见 [0.1.10 修订规范](doc/0.1.10%20修订规范.md) 和 [问题报告](doc/错误与问题汇报.md)。语音入口仍暂停。

三个 Windows 分发形态：`DaysCom-0.1.11-Setup.exe` 安装到当前用户，`DaysCom-0.1.11-Portable.zip` 解压即用且数据在程序旁的 `UserData`，`DaysCom-0.1.11.zip` 解压即用且与安装版一样使用 Electron 用户目录。便携包的系统凭据仍由本机凭据库管理，不随文件夹移动。安装包未签名。构建拒绝覆盖已有同版本输出。

```powershell
.\.dayscom-venv\Scripts\python.exe -s -X utf8 distribution/windows.py
$env:DAYSCOM_TEST_EXE=(Resolve-Path release/DaysCom-0.1.10/DaysCom.exe).Path
node tests/desktop.mjs
node tests/layout.mjs
.\.dayscom-venv\Scripts\python.exe -s -X utf8 distribution/windows.py --archive
.\.dayscom-venv\Scripts\python.exe -s -X utf8 distribution/windows.py --portable
.\.dayscom-venv\Scripts\python.exe -s -X utf8 distribution/windows.py --installer "C:\path\to\ISCC.exe"
```

同版本修订可给构建、压缩、便携和安装版命令各加同一个 `--revision repair1`，生成独立文件名，应用版本保持 package.json 中的值。0.1.11 支持在后台取图和点击当前授权标签，标准 15×15 同屏五子棋可在检测到有效落子后继续。详情见[修订规范](doc/0.1.11%20修订规范.md)。

打包产物保存在本机 release 目录。ZIP 内包括运行时、应用资源、FFmpeg 和许可说明。应用数据与 API 凭据存储在应用包外。开发包需独立评估签名、升级恢复与分发许可后再正式发布。

## 历史、第三方文件与私有数据

- [src.kimi](src.kimi/) 是 Kimi K3.1 Pro 旧工程的原路径存档，基线提交 `bd4a5892b9ef81c50c8240a124e607fad6955499007c830aa0b31a08f78d4f8e`。旧规范、说明、源码、锁文件、测试、打包脚本和开发记录只供追溯。新版不从这里加载代码、依赖或配置。依赖、缓存和本地打包输出不纳入版本控制。
- [ffmpeg](ffmpeg/) 是原样保留的 Windows 静态构建，版本 `2026-12-17-git-56e11dfd4e-essentials_build-www.gyan.dev`。三个程序使用 Git LFS（Git 的大文件存储扩展）；克隆前安装 Git LFS，已有克隆可在仓库执行下列命令。若可执行文件只是很小的文本指针，不可当作可运行程序。

  ```sh
  git lfs install --local
  git lfs pull --include="ffmpeg/bin/*.exe"
  git lfs fsck
  ```

  请随二进制保留 [GPL v3 许可](ffmpeg/LICENSE)、[原始构建说明](ffmpeg/README.txt) 和 [源码获取信息](src.kimi/packaging/FFMPEG_SOURCE_OFFER.txt)。第三方程序不属于 DaysCom 原创代码；新版发布前另行核查所分发构建的对应源码及依赖说明。
- `key/`、`dev_prompts/` 仅限本机，不上传、不打包。请勿把真实密钥、用户数据或私有对话写入示例、工单、截图或测试。将来应用只在本机应用数据目录管理分用户数据，凭据由系统安全存储保管。
