# DaysCom

DaysCom 是一个长期陪伴用户的桌面智能体：以会话和聊天为主界面，并逐步接入共同阅读、视频陪看、浏览器操作、日程和日记。

## 技术方向

- 后端：Python、OpenAI Agents SDK、SQLite。
- 桌面与前端：Electron、React。
- 进程通信：Python 与 Electron 通过标准输入输出交换 JSON-RPC 消息，React 通过受限制的 Electron 预加载接口访问应用能力。
- 工具系统：所有 Agent 操作使用统一 Function Tool 注册表，功能型子 Agent 使用 Agent as Tool；无权限工具仍暴露定义，并在执行时返回权限错误。
- 数据与隐私：业务数据默认保存在本机应用数据目录，API Key 使用本地密钥存储；仓库中的 `key/` 仅供本地开发，禁止提交。

## 当前状态

项目已完成 M1 和 M2：支持供应商配置、SQLite 会话与 Agents SDK 流式聊天、统一 Function Tool 注册表、全量工具定义暴露、执行权限和单次人工确认、工作区与文件/代码/命令工具，以及日程和日记的多视图界面、AI 读写工具、版本冲突与历史记录。下一阶段是 M3 阅读与格式转换，具体完成度以 [总体开发进度](dev_progress/总体开发进度.md) 为准。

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
