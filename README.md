# DaysCom

DaysCom 是一个长期陪伴用户的桌面智能体：以会话和聊天为主界面，并逐步接入共同阅读、视频陪看、浏览器操作、日程和日记。

## 技术方向

- 后端：Python、OpenAI Agents SDK、SQLite。
- 桌面与前端：Electron、React。
- 进程通信：Python 与 Electron 通过标准输入输出交换 JSON-RPC 消息，React 通过受限制的 Electron 预加载接口访问应用能力。
- 工具系统：所有 Agent 操作使用统一 Function Tool 注册表，功能型子 Agent 使用 Agent as Tool；无权限工具仍暴露定义，并在执行时返回权限错误。
- 数据与隐私：业务数据默认保存在本机应用数据目录，API Key 使用本地密钥存储；仓库中的 `key/` 仅供本地开发，禁止提交。

## 当前状态

MVP 主链路已集中构建：聊天、阅读与 OCR 接口、视频播放器、Chromium 浏览器与 Browser Use、日程日记、基础三层记忆和五格式逐消息导出均已接入。真实 Electron 已验收聊天、阅读批注与连续滚动、日程日记、浏览器导航和页面快照。MinerU 云端文字层与随包 FFmpeg 的截帧/裁剪也已使用本地凭据和二进制实际验证。

## 本地运行

环境要求：Windows、Python 3.12、Node.js 24 或更高版本。

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r backend/requirements.lock
.venv/Scripts/python -m pip install -e ./backend --no-deps
npm ci
npm run dev
```

桌面进程会优先使用项目 `.venv`。生产模式构建和完整验收：

```bash
npm run build
npm test
```

测试包含前端状态测试、桌面 RPC 测试、Python 会话与 Agents SDK 工具调用集成测试、工具权限与确认、路径逃逸、富文本读写、代码和命令执行、日程日记业务测试，以及真实 Electron 中的聊天、日程和日记创建与重启持久化验收。外部供应商的账户与具体模型能力仍需用户配置后分别实测。

## 文档

- [功能描述](doc/功能描述.md)：界面、交互、工具、子 Agent、配置和导入导出的完整需求。
- [技术方案书](doc/技术方案书.md)：进程边界、模型适配、工具权限、文档与视频管线、浏览器控制、记忆和实施阶段。
- [技术细节书](doc/技术细节书.md)：数据实体、RPC、工具参数、状态机、算法、错误码和验收设计。
- [错误与问题汇报](doc/错误与问题汇报.md)：问题现象、原因、代码位置、修复和验收记录。
- [AGENTS.md](AGENTS.md)：所有开发 Agent 必须遵守的项目与记录规范。

## 开发记录

- `dev_progress/` 随仓库维护，按总体和模块记录每个可验收功能的构建过程。
- `dev_prompts/` 仅保存在本机，用于记录完整提示词、模型、思考强度、回复和实际更改；该目录已被 Git 忽略，不上传远程仓库。
- 每个重大功能通过验收后提交并推送，提交信息直接说明模块或功能的构建、迭代内容。

## 实施阶段

1. M1：桌面工程、配置、SQLite、会话和真实流式聊天最小闭环。
2. M2：工具与权限基座、工作区、文件与命令、日程和日记。
3. M3：PDF 转换阅读、批注图层和 AI 伴读。
4. M4：视频播放、截帧裁剪和原生视频理解。
5. M5：完整 Chromium 浏览器管理界面和 Browser Use。
6. M6：三级记忆、状态管家、主动行为和完整会话挂载。
7. M7：数据导入导出、语音试行、发布验收；安卓迁移单独立项。


## Windows 打包（v0.1.0）

打包前将 FFmpeg 完整构建放在仓库本地 `ffmpeg/`，API Key 放在 `key/`；两者均被 Git 忽略，不会进入提交。执行：

```bash
npm run package:win
```

产物位于 `build/`：

- `DaysCom-0.1.0-Portable.exe`：便携版，数据保存在程序旁的 `DaysComData/`。
- `DaysCom-0.1.0-Setup.exe`：安装版，数据保存在系统用户数据目录。
- `DaysCom-0.1.0-NoInstall.zip`：ZIP 免安装版，数据位置与安装版一致。

应用包含独立 Python 后端和 `resources/ffmpeg/bin/ffmpeg.exe`，目标机器无需另装 Python 或 FFmpeg。FFmpeg 版权属于 FFmpeg developers；其 GPLv3 许可、原构建说明、对应源码链接和未修改声明随包提供，详见 `THIRD_PARTY_NOTICES.md`。
