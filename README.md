<p align="center"><img src="design/logo/xunyi-logo-1024.png" width="128" alt="寻意 · 短剧工作台 Logo"></p>

# 寻意 · 短剧工作台

**Xunyi Short Drama Workbench**

一个面向短剧 / 短视频创作的 Windows 桌面工具：把剧本与设定资料整理成项目资料库，管理角色、场景、道具与分镜，调用 AI 模型生成与编辑素材，并把已采用的素材打包成交付包。

> **当前范围**：资料整理、资产与分镜管理、AI 图像 / 视频生成、素材交付。
>
> **不包含**：时间线剪辑与成片渲染——「交付中心」导出的是**素材交付包**（图片、视频、参考图、项目资料 + 交付清单 CSV），不是剪辑后的成片；当前也未集成剪辑软件 Concat。

- 桌面端：Electron 44 + React 19 + TypeScript，Windows x64
- 数据：本机 SQLite 项目库；项目数据与 API Key 均保存在本机

## 功能

| 模块 | 说明 |
|---|---|
| 我的项目 | 新建 / 切换项目，按项目隔离资料与素材 |
| 资料管理 | 导入 Markdown / TXT / JSON / CSV / Excel 剧本与设定资料，解析、校验、编辑、查询；支持导出规范包给外部 AI 整理资料并校验结果（见下方「规范包」；校验器需要 Python 3） |
| 资产工作台 | 角色 / 场景 / 道具资产库与版本管理；AI 图片生成、图片局部优化；角色音色配置 |
| 分镜工作台 | 分镜脚本与镜头管理；镜头图片 / 视频生成与保存、对比分屏等 |
| 素材库 | 查看生成结果与导入素材 |
| 任务中心 | AI 生成任务队列、状态与失败重试 |
| 交付中心 | 按项目 / 分集 / 镜头导出素材交付包（含 README、交付清单 CSV 与交付记录） |
| 设置 | 模型与接口配置（DashScope、Kling、OpenAI 兼容等，按所配服务使用）、密钥、存储备份、日志诊断、界面偏好 |

> AI 生成需要自备对应服务商的 API Key 与账户额度，费用由服务商收取；本工具不提供模型服务。

## 规范包：为什么有、怎么用

「资料管理」里的 **「整理创作资料」** 可以导出一个 `规范包.zip`。它不是软件运行所需的文件，也不是最终要导入的资料，而是一套交给**外部 AI**（例如免费的对话模型）的资料整理规范：让 AI 按统一字段、ID 和章节规则，把原始剧本整理成工作台能够稳定导入的 Markdown。

### 为什么需要规范包

整理剧本和设定时，如果只对 AI 说“帮我整理一下”，常见问题是字段名不统一、角色/场景/道具在不同分集里重复定义、ID 引用对不上、每集格式都不一样，最后导入失败或数据混乱。

规范包把这些约定提前固定下来：

| 包内文件 | 作用 |
|---|---|
| `01_整理指令.md` | 让 AI 先确认视觉定位，再按「共享基线 + 每集增量」整理 |
| `02_字段契约.md` | 字段名、取值、ID 和引用规则的唯一依据；其他文件与它冲突时以它为准 |
| `03_模板_共享基线.md` | 全片共享的角色、场景、道具等只定义一次，可直接导入 |
| `04_模板_分集.md` | 每集只写增量并引用已定义对象，可直接导入 |
| `validate.py` | 交付前的只读校验器：检查字段、结构、ID 与引用 |
| `README.md` | 包内使用说明（不用上传给 AI） |

这样，你可以用自己常用的外部 AI 完成资料整理，不需要在工作台里配置文本模型；整理结果经过校验后再导入，能减少反复返工。当前随应用内置的规范包版本为 **v2.3.9（暂时定版）**。

### 怎么用

1. 打开一个项目，进入 **「资料管理」→「整理创作资料」**，点击 **「下载规范包（ZIP）」** 并解压。
2. 把 `01_整理指令.md`、`02_字段契约.md`、`03_模板_共享基线.md`、`04_模板_分集.md`、`validate.py` 和原始剧本交给 AI（`README.md` 本身不用上传）。更具体地说：AI 先和你确认视觉定位并输出**共享基线**，随后按 `04_模板_分集.md` 逐集输出增量，每轮末尾带 ID Index；基线之后如果新增资产或资产变体，先单独输出资产补充包，再生成引用它的分集。
3. 让 AI 按 `02_字段契约.md` 把结果写成 Markdown：角色、场景、道具只定义一次，视觉细节写进对应字段或 `visual_prompt`。把输出保存为 `.md` 文件（UTF-8，带不带 BOM 均可，也兼容 GBK）。
4. 在本机运行校验器（需要 Python 3），检查字段、结构、ID 和引用错误：

   ```powershell
   python validate.py 共享基线.md 资产补充包.md 第01集.md 第02集.md
   ```

   校验器只读不改。**同一批的共享基线、资产补充包和全部分集要一起传入**：分批导入可以，分批校验不行；只传其中一部分可能漏掉跨批引用问题。有错误先修正，再进入下一步。
5. 回到项目，在 **「资料管理」→「导入资料」** 中按 **共享基线 → 资产补充包 → 分集** 的顺序导入。导入预览还会再校验一次，通过后资料进入结构化资料库，并保留版本历史。

## 界面截图

> 截图来自示例项目《晚风照相馆》（非真实生产项目）。

**资产工作台** —— 角色、场景、道具与图片版本管理

![资产工作台](docs/screenshots/assets.png)

**分镜工作台** —— 分集、场次、镜头与首帧预览

![分镜工作台](docs/screenshots/storyboard.png)

**资料管理** —— 剧本、角色、场景、道具、分镜与提示词

![资料管理](docs/screenshots/docs.png)

## 安装（Windows）

从本仓库的 [Releases](../../releases) 页面下载 `Xunyi-<版本>-setup.exe` 并运行。

- 系统要求：Windows 10 x64 或 Windows 11 x64。
- 安装包**已内置 ffmpeg / ffprobe**（9.0.2，GPLv3 构建），无需另外安装 ffmpeg、Node 或 Python。
- 首版安装包**未做代码签名**：如果 Windows 弹出 SmartScreen「已保护你的电脑 / 未知发布者」，点「更多信息 → 仍要运行」即可。
- 默认按当前用户安装（不弹 UAC），可在安装向导中改安装目录。
- 升级：下载新版本安装包覆盖安装；项目数据与设置默认保留。卸载默认保留用户数据。

## 从源码运行

环境：Windows 10/11 x64、Node.js 24、pnpm 11。

```powershell
cd app
pnpm install
pnpm dev          # 开发模式（Electron 窗口）
pnpm run web      # 可选：浏览器里的开发测试台（开发调试用，非产品形态）
```

构建 Windows 安装包：

```powershell
cd app
pnpm run dist     # 产物：app/dist/Xunyi-<版本>-setup.exe
```

`dist` 会先运行 `scripts/prepare-ffmpeg.mjs`：优先从本仓库 `tools/bin/ffmpeg-9.0.2-essentials_build/` 复制并校验，否则从 gyan.dev 下载固定版本、校验 SHA-256 后放入 `app/vendor/ffmpeg/`（该目录被 `.gitignore` 忽略）。构建机需要联网，或本地已有该 ffmpeg 构建。

## 配置与数据

- 模型服务与 API Key 在应用内「设置 → 模型与接口设置」中配置；密钥使用 Windows DPAPI 加密后保存在本机，不会写入项目文件或日志，也不会上传。
- 项目数据（项目库、素材等）保存在 Electron 的用户数据目录（`app.getPath('userData')`，Windows 下通常为 `%APPDATA%\xunyi-workbench`）。可用环境变量 `WORKBENCH_USER_DATA` 指定其他数据目录（开发 / 便携场景）。
- 设置里提供存储备份与日志诊断入口，具体以界面为准。

## ffmpeg

安装包内置 `resources/ffmpeg/ffmpeg.exe`、`ffprobe.exe`（ffmpeg 9.0.2，gyan.dev essentials 构建，GPLv3）。查找顺序：

1. 显式传入的路径
2. 环境变量 `FFMPEG_PATH`
3. 打包后的 `resources/ffmpeg/`；源码开发期查 `app/vendor/ffmpeg/` 与 `tools/bin/`
4. `PATH`

源码开发可执行 `pnpm run prepare:ffmpeg` 准备 `app/vendor/ffmpeg/`，或手动把 ffmpeg / ffprobe 放到 `tools/bin/`。

## 测试

```powershell
cd app
pnpm typecheck
pnpm test:api
pnpm test:acceptance     # 103 个测试脚本，约 1–2 分钟
pnpm run check           # 全量：typecheck + 各冒烟 + 构建 + acceptance + smoke + web:smoke
```

部分测试需要：

- **Python 3**（`python` 在 PATH 中）：规范包校验器相关测试会调用 `python` 执行 `validate.py`；
- **ffmpeg / ffprobe**：`test:ffmpeg` 及部分媒体测试需要，按上面「ffmpeg」一节准备。

应用运行时不需要 Python。

## 目录结构

```
app/
  src/main/         主进程（IPC 处理器、领域逻辑、适配器、数据库、导出）
  src/preload/      预加载脚本
  src/renderer/     React 界面
  src/shared/       共享契约与规范包（README / 01 / 02 / 模板 / validate.py）
  tests/            103 个 Node 验收与边界测试
  scripts/          冒烟测试、构建辅助、prepare-ffmpeg 等
examples/           示例项目（E14-D《雨夜来信》：Markdown / JSON / Excel 三种表达）
design/logo/        品牌 Logo（SVG 源文件 + 1024 PNG）
docs/screenshots/   README 界面截图
tools/init-db.mjs   本地建库脚本（配合 schema.sql）
schema.sql          v1 初始 DDL（迁移 1 与 tools/init-db.mjs 使用；现行结构见 app/src/main/db/migrations.ts）
.github/workflows/  GitHub Actions 发布流水线
```

## 已知限制

- 仅支持 Windows x64（Windows 10 / 11）；暂无 macOS / Linux 版本。
- 不提供时间线剪辑、特效与成片渲染；交付物是素材交付包。
- 首版安装包未签名，可能触发 SmartScreen 提示。
- 生成类功能依赖第三方模型服务，可用性与计费以服务商为准。

## 许可

本项目源码以 [MIT](LICENSE) 发布。安装包内附带的 FFmpeg 采用 GPLv3（独立进程调用，不链接进本程序）；第三方组件与源码获取方式见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
