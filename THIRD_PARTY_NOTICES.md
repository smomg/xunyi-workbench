# 第三方组件与许可声明

本项目**源代码**以 MIT 许可证发布，全文见根目录 [LICENSE](LICENSE)。
随 Windows 安装包分发的第三方组件如下。

## FFmpeg（GPLv3）

- 组件：FFmpeg / ffprobe（Windows x64 可执行文件）
- 版本与构建：9.0.2-essentials_build，构建者 gyan.dev
- 构建/下载页：<https://www.gyan.dev/ffmpeg/builds/>
- 本版本归档：<https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip>
  - SHA-256：`60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba`
- 许可证：GNU General Public License v3.0（GPLv3）。许可证全文随安装包内 `resources/ffmpeg/LICENSE` 提供，亦可从 <https://www.gnu.org/licenses/gpl-3.0.txt> 获取。
- 对应源码：FFmpeg 9.0.2 源码可从 <https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz> 或 <https://github.com/FFmpeg/FFmpeg/releases/tag/n9.0.2> 获取。本项目未修改 FFmpeg 源码。GitHub Releases 的同一发布页同时提供对应的 FFmpeg 源码包；如无法从上述地址获取，可在本项目 GitHub Issues 留言，我们会在发布之日起至少三年内免费提供对应源码。
- 使用方式：本项目以独立可执行文件、通过子进程调用 FFmpeg，不把 FFmpeg 链接进本项目程序；本项目自身代码仍按 MIT 分发。

## npm 依赖

运行时/构建依赖及其传递依赖各自保留原许可证，主要包括：

- Electron — MIT
- React、React DOM — MIT
- SheetJS xlsx — Apache-2.0
- electron-vite、Vite — MIT
- TypeScript — Apache-2.0
- electron-builder — MIT

各依赖的许可证全文见 `node_modules/<包名>/LICENSE*` 或各自的上游仓库。
