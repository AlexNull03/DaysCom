# DaysCom

一个让用户决定何时陪伴、看什么、能做什么的桌面智能体。希望它既能在聊天中记住前情，也能在读书、看视频、浏览网页和安排生活时理解眼前的内容；用户关掉授权后，它应当停下来。

**2026-12-20 · 新版核心工作台与本地视频开发版。** 可以创建本机用户、配置模型、管理会话与草稿、发起流式聊天、通过确认使用工作区文件，以及播放本地视频、截图、裁剪和挂载会话。真实供应商联调、隔离命令执行与原生视频理解仍待验收。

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

创建本机用户后，在「模型与服务」添加供应商并核对服务地址。通过「录入 API Key」在本机密码窗口录入凭据，再获取模型列表或手工填写模型标识，选择「保存并使用」。聊天内容发往当前模型服务。工具需要读取并提交工作区内容时，会显示目标和目的地并等待确认。

```powershell
$env:PYTHONPATH = 'service'
.\.dayscom-venv\Scripts\python.exe -m unittest discover -s tests -v
npm.cmd test
npm.cmd run test:desktop
```

桌面测试启动独立的本机测试服务和临时用户库。布局与错误截图在本机 `test-results/desktop/`。应用无法连接后端时，先检查 `.dayscom-venv` 的 Python 和依赖，并重新运行构建。默认用户数据由 Electron 写入本机应用数据目录下的 `profiles-v1/`。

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
