# DaysCom 第三方组件与版权声明

DaysCom v0.1.0 包含以下第三方组件。各组件权利归其原作者和贡献者所有。

## FFmpeg

- 版权：Copyright © 2000–2026 the FFmpeg developers。
- 本构建来源：gyan.dev 的 FFmpeg 64-bit static Windows essentials build。
- 构建版本：`2026-12-17-git-56e11dfd4e-essentials_build-www.gyan.dev`。
- 上游项目：https://ffmpeg.org/
- 构建发布方：https://www.gyan.dev/ffmpeg/builds/
- 对应源代码：https://github.com/FFmpeg/FFmpeg/commit/56e11dfd4e
- 许可：GNU General Public License v3。完整许可随包位于 `resources/ffmpeg/LICENSE`，原构建说明位于 `resources/ffmpeg/README.txt`，源代码获取说明位于 `resources/ffmpeg/SOURCE_OFFER.txt`。

DaysCom 未修改 FFmpeg 二进制，不以任何形式声称拥有 FFmpeg 的作者权或版权。FFmpeg 作为独立命令行程序提供视频截帧和裁剪功能。原作者不对 DaysCom 提供担保或背书。

## Electron / Chromium

Electron 与 Chromium 由各自项目和贡献者所有。其许可信息包含在 Electron 分发文件及 `resources` 中。

## Python 与开源依赖

DaysCom 后端使用 OpenAI Agents SDK、PyMuPDF、Pydantic、aiosqlite、keyring、ReportLab、python-docx、python-pptx、pypdf、XlsxWriter 等组件。各组件名称、作者和许可属于对应项目；详细版本见仓库 `backend/requirements.lock`。

## MinerU

MinerU 是独立的文档解析服务。DaysCom 通过用户配置的官方 API 调用该服务，不将 MinerU 服务或模型声明为 DaysCom 自有成果。MinerU 相关权利属于其原作者与贡献者。
