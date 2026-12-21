<div align="center">

<img src="icon.svg" alt="TypeTree Logo" width="96" height="96" />

# TypeTree

**高信息密度的结构化数据可视化工作台 · High-Density Structural Data Workbench**

[![CI](https://github.com/LaneSun/typetree/actions/workflows/ci.yml/badge.svg)](https://github.com/LaneSun/typetree/actions/workflows/ci.yml)
[![Release](https://github.com/LaneSun/typetree/actions/workflows/release.yml/badge.svg)](https://github.com/LaneSun/typetree/actions/workflows/release.yml)
[![Web Edition](https://github.com/LaneSun/typetree/actions/workflows/pages.yml/badge.svg)](https://lanesun.github.io/typetree/)
[![Latest Release](https://img.shields.io/github/v/release/LaneSun/typetree?include_prereleases&label=release)](https://github.com/LaneSun/typetree/releases)
[![License: Unlicense](https://img.shields.io/badge/license-Unlicense-blue.svg)](UNLICENSE)

[🌐 在线体验网页版 / Launch Web Edition](https://lanesun.github.io/typetree/) · [📦 下载桌面端 / Download Desktop](https://github.com/LaneSun/typetree/releases) · [🐛 反馈问题 / Issues](https://github.com/LaneSun/typetree/issues)

</div>

---

## 简介 · Introduction

**TypeTree** 是一款面向 **JSON、JSONC、CSV / TSV** 等结构化数据的高信息密度可视化工作台。与传统缩进文本或松散卡片编辑器不同，TypeTree 采用克制锐利的平面空间排版（`0px` 直角几何、无冗余阴影与装饰、精心考量的间距与 OKLCH 语义配色），在有限屏幕空间内提供最大化的结构清晰度与交互效率。

> **v2 架构重写（当前预览版 `v2.0.0-alpha.1`）**：基于扁平类型化数组 `BaseTape` 核心引擎、虚拟化 Canvas 2D 渲染器、Facet 驱动微内核与可扩展插件体系全面重构，同时提供**桌面端（Electron）**与**零安装网页版（GitHub Pages）**。

**TypeTree** is a high-density visual workbench for structured data (**JSON**, **JSONC**, **CSV / TSV**). Designed around crisp flat geometry (`0px` corners, zero decorative drop-shadows, deliberate spacing, and perceptually uniform OKLCH palettes), TypeTree maximizes information density and structural clarity without visual clutter.

> **v2 Rewrite (current preview `v2.0.0-alpha.1`)**: Rebuilt from the ground up on a flat typed-array `BaseTape` document core, virtualized Canvas 2D spatial renderer, Facet-driven microkernel, and extensible plugin architecture—available both as a **Desktop App (Electron)** and as a **zero-install Web Edition (GitHub Pages)**.

---

## 界面预览 · Interface

### 树形结构、二维矩阵、JSONC 注释与深浅双主题 · Tree, 2D Matrix, JSONC Comments & Light/Dark Themes

![TypeTree v2 Interface](screenshots/interface.png)

### 交互式数据表格与内嵌 Monaco 源码分屏 · Interactive DataTable & Embedded Monaco Split View

![TypeTree v2 DataTable and Monaco Split View](screenshots/workbench.png)

---

## 在线网页版与桌面端 · Web Edition & Desktop App

### 🌐 网页版 · Web Edition

直接打开 **[https://lanesun.github.io/typetree/](https://lanesun.github.io/typetree/)** 即可在浏览器中使用，所有解析与编辑均在本地完成，**不会上传任何数据**：

- **拖拽导入**：默认开箱支持 `.json`、`.jsonc`（安装对应格式插件如 `@typetree/plugin-csv` 后动态扩展 `.csv`、`.tsv` 等），拖放未注册后缀的文件时会自动从插件索引推荐并支持一键 **安装并打开**（支持多文件批量拖入，即使处于分屏/Monaco 源码视图也同样生效）。
- **本地读写与导出**：在支持的浏览器中通过 File System Access API 直接打开并原位保存本地文件；在其他浏览器中自动回退为文件选择器打开与下载保存。
- **剪贴板直贴**：在起始页直接按 `Ctrl/⌘ + V`（或点击「从剪贴板新建」）即可从文本或文件立即创建文档。
- **多标签与会话恢复**：支持多标签页工作区、最近文件列表与浏览器本地会话恢复。

Open **[https://lanesun.github.io/typetree/](https://lanesun.github.io/typetree/)** directly in your browser—100% client-side with zero data uploaded:

- **Drag & Drop Anywhere**: Supports `.json` and `.jsonc` out of the box, and dynamically extends to `.csv`, `.tsv`, and other formats as codec plugins (such as `@typetree/plugin-csv`) are installed—dropping an unregistered extension offers one-click **Install & Open** from plugin indexes (works across the entire window, including over the Monaco pane).
- **Open & Save**: Uses the browser File System Access API for native open and in-place save where supported, with automatic file-picker and download fallback everywhere else.
- **Instant Paste**: Press `Ctrl/⌘ + V` on the Start Surface (or click *New from Clipboard*) to open pasted JSON/JSONC/CSV immediately.

### 📦 桌面客户端 · Desktop Releases

前往 **[GitHub Releases](https://github.com/LaneSun/typetree/releases)** 下载对应平台的预编译安装包：

| 平台 · Platform | 安装包格式 · Packages | 说明 · Notes |
| --- | --- | --- |
| **Linux (x64)** | `.AppImage` / `.deb` / `.rpm` | 免安装便携镜像及 Debian/Ubuntu、Fedora/RHEL 原生包 |
| **Windows (x64)** | `TypeTree-Setup-*-x64.exe` | NSIS 安装向导，支持自定义安装路径与文件关联 |

桌面端额外提供：无边框锐利窗口体验、原子写盘防损坏、崩溃恢复 WAL 日志、外部磁盘文件变更实时监听与差异对比、本地文件系统插件持久化（支持 `esbuild` 安装期打包与本地源码热重载）与高权限 `api.host` 原生能力桥接，以及 `.json` / `.jsonc` 系统默认文件关联。

---

## 核心特性 · Key Features

- **高性能文档与渲染引擎 · High-Performance Core & Canvas Engine**
  - 基于扁平 `Uint32Array` / `Float64Array` 结构的 `BaseTape` 文档引擎、独立 Web Worker 后台压实（Compaction）与事务历史栈（支持大文档遍历与毫秒级单点增量编辑）。
  - 虚拟化 Canvas 2D 空间布局渲染器，支持同宽标量编辑 $O(k)$ 增量布局、滚动时**表格表头与父块头部 Sticky 吸顶**、亚像素对齐线条、自由缩放与插件级自定义绘制 / DOM 槽位扩展。
- **多视图透镜 · Multi-Lens Visualization**
  - **树形（Tree）**：结构化嵌套块、数组方括号与折叠摘要。
  - **表格（DataTable）**：不仅支持对象数组与同构键值映射，还支持扁平对象属性表、一维/二维数组表格化投影及嵌套路径列扁平化（`a.b.c`）；支持列宽拖拽、列顺序拖拽重排、列显隐、按列过滤、排序提交、底部汇总行（计数 / 非空 / 求和等）及由 `TableExporterFacet` 动态驱动的 JSON / NDJSON / Markdown / CSV / TSV 导出。
  - **二维矩阵（2D Matrix）**：数值二维数组以紧凑对齐网格呈现，支持快捷调整列数。
  - **分屏与源码（Split / Raw）**：深度内嵌轻量核心 **Monaco Editor**（语法高亮通过 `EditorLanguageFacet` 插件化扩展），与结构化画布双向增量同步，提供格式化、压缩、差异对比与统一 JSON Schema 诊断标记。
- **完整的 JSON / JSONC 及可扩展格式生态 · First-Class JSON/JSONC & Pluggable Codecs**
  - 原生保留并可视化展示 **JSONC 注释**（前导/行内/内部注释），支持直接在画布与检查器中新增、编辑和一键显隐注释。
  - 容错解析（原生无损 64 位 `BigInt` 支持、尾逗号、语法错误恢复定位）与**重复键（`DUP`）高亮及一键修复**。
  - 文件选择器、拖拽提示、导出器与语法高亮完全以已激活插件为单一事实源（SSOT）；在左侧扩展侧边栏一键安装 `@typetree/plugin-csv` 即可原生读写与表格编辑 **CSV / TSV**。
- **JSON Schema 智能校验与控件 · JSON Schema Validation & Inline Widgets**
  - 实时校验文档并汇总至底部「问题」面板与 Monaco 源码标记，支持一键快速修复与缺失必填键补全。
  - 支持 `oneOf` / `anyOf` 变体切换、远程 `$schema` 异步加载与相对 `$ref` 自动解析。
  - 针对 Schema 类型与 `format` 自动提供定制内联控件：颜色选择器、日期/时间选择器、枚举下拉框、数值滑块/拖拽微调器。
- **插件化微内核架构 · Plugin-First Architecture**
  - 核心工作台逻辑抽象至格式无关的 `@typetree/structural-workbench`，所有格式编解码器、透镜、自定义绘制器、DOM 槽位、语言高亮、表格导出器、检查器扩展、命令与菜单均通过 Facet / Extension SDK 注册。
  - 全部扩展管理集成于左侧**扩展侧边栏**（已安装 / 发现 / 源与安装），支持通过插件索引（Index）、NPM 包、GitHub 仓库、URL 及桌面端本地目录（`local:`）安装与热启停；生产模式与测试夹具插件（`plugin-dev-fixtures`）清晰隔离。
- **工作台效率工具 · Workbench Productivity**
  - 全局命令面板（`Ctrl/⌘ + K`）、支持正则与 JSONPath 的查找替换、JS 表达式批量变换、大纲导航与历史时间线回溯。

---

## 快捷键 · Keyboard Shortcuts

> macOS 下 `Ctrl` 自动映射为 `⌘`（可在应用内随时按 `?` 查看完整快捷键列表）。

### 导航 · Navigation

| 快捷键 · Shortcut | 中文说明 | English Description |
| --- | --- | --- |
| `↑ / ↓ / ← / →` | 移动选择、折叠或展开节点 | Move selection, collapse or expand nodes |
| `Enter` / `F2` | 编辑选中值、激活控件或重命名键 | Edit selected value, activate widget, or rename key |
| `Tab` / `Shift+Tab` | 提交并前进（编辑时）/ 插入类型选择器 | Commit and advance / Insert type selector |
| `Space` | 切换布尔值或激活控件 | Toggle boolean value or activate widget |
| `PageUp` / `PageDown` | 按页移动选择 | Move selection by page |
| `Alt+↑` / `Alt+↓` | 上移或下移项 | Move item up or down |
| `Ctrl/⌘ + A` | 全选同级 | Select all siblings |
| `F8` / `Shift+F8` | 跳到下一个 / 上一个问题 | Jump to next / previous problem |
| `Esc` | 关闭浮层、取消编辑或清除选择 | Close overlay, cancel edit, or clear selection |

### 编辑 · Editing

| 快捷键 · Shortcut | 中文说明 | English Description |
| --- | --- | --- |
| `Ctrl/⌘ + Z` / `Ctrl/⌘ + Shift + Z` | 撤销 / 重做 | Undo / Redo |
| `Ctrl/⌘ + X` / `C` / `V` | 剪切 / 复制 / 粘贴 | Cut / Copy / Paste |
| `Ctrl/⌘ + D` | 复制当前选中项 | Duplicate selection |
| `Del` / `Backspace` | 删除选中项 | Delete selection |
| `Ctrl/⌘ + /` | 添加或编辑注释 | Add / edit comment |
| `Ctrl/⌘ + Shift + /` | 添加或编辑行内注释 | Add / edit inline comment |
| `Ctrl/⌘ + Shift + T` | JS 表达式变换 | JS expression transform |
| `Shift + Alt + F` | 格式化文档 | Format document |
| `e` / `)` | 原地展开提取 | Extract in place |
| `Ctrl/⌘ + Shift + C` / `Ctrl/⌘ + Alt + C` | 复制 JSONPath / JSON Pointer | Copy JSONPath / JSON Pointer |

### 视图、查找与文件 · View, Search & Files

| 快捷键 · Shortcut | 中文说明 | English Description |
| --- | --- | --- |
| `Ctrl/⌘ + K` / `Ctrl/⌘ + Shift + P` | 打开命令面板 | Open command palette |
| `Ctrl/⌘ + F` / `Ctrl/⌘ + H` | 查找（键/值/JSONPath）/ 替换 | Find / Find and replace |
| `F3` / `Shift + F3` | 下一个 / 上一个匹配项 | Find next / previous match |
| `Ctrl/⌘ + Shift + D` | 查看文档更改差异 | Review changes diff |
| `Ctrl/⌘ + B` / `I` / `J` | 切换侧边栏 / 检查器 / 底部面板 | Toggle sidebar / inspector / bottom panel |
| `Ctrl/⌘ + +` / `-` / `0` | 放大 / 缩小 / 重置缩放 | Zoom in / out / reset |
| `Alt + Click` | 递归折叠 / 展开子树 | Recursive fold / unfold subtree |
| `Alt + ←` / `Alt + →` | 减少或增加矩阵列数 | Decrease or increase matrix columns |
| `Ctrl/⌘ + Alt + N` / `Ctrl/⌘ + O` | 新建文档 / 打开文件 | New document / Open file |
| `Ctrl/⌘ + Shift + V` | 从剪贴板新建文档 | New from clipboard |
| `Ctrl/⌘ + S` / `Ctrl/⌘ + Shift + S` | 保存 / 另存为 | Save / Save As |
| `Ctrl/⌘ + ,` / `Ctrl/⌘ + Shift + X` | 打开设置 / 扩展面板 | Open settings / Extensions |
| `Ctrl/⌘ + W` / `Ctrl/⌘ + Tab` / `1..9` | 关闭或切换标签页 | Close / switch tabs |

---

## 仓库结构 · Monorepo Architecture

```text
typetree/
├── apps/
│   ├── web/                       # Svelte 5 + Vite + Monaco 主工作台（同时产出网页版与桌面端渲染层）
│   └── desktop-electron/          # Electron 主进程、预加载桥接、无边框窗口与原生文件系统 IPC
├── packages/
│   ├── kernel/                    # 微内核上下文、DI 服务与生命周期管理
│   ├── core/                      # 扁平 BaseTape 文档引擎、DocStore、事务历史、FacetRegistry、I18n
│   ├── worker-engine/             # 后台压实（Compaction）与重计算工作线程
│   ├── layout-renderer/           # 虚拟化 Canvas 2D 空间布局引擎、Sticky 分层、拖拽选区与 OKLCH 主题
│   ├── ui-shell/                  # 跨插件复用的锐利 0px 工作台壳层与定制输入控件
│   ├── plugin-sdk/                # 插件定义契约、Facet 令牌（Codec/Lens/Painter/Slot/Language/Exporter）与高权限宿主接口
│   ├── structural-workbench/      # 格式无关的结构化工作台引擎（大纲、面包屑、视图状态与透镜分发，零 JSON 依赖）
│   ├── plugin-manager/            # DSH 插件索引、NPM / GitHub / Local 安装器、IndexedDB/磁盘存储与启停管理
│   ├── plugin-json/               # 默认安装的 JSON / JSONC 编解码、DataTable / Matrix 透镜、远程 Schema 解析与内联控件
│   ├── plugin-csv/                # 可按需安装的 CSV / TSV 编解码、Monarch 高亮与表格导出插件
│   ├── plugin-json-stats/         # 结构统计信息扩展
│   ├── plugin-inspector-extras/   # 检查器增强解码器（Base64 / JWT / 时间戳等）
│   ├── plugin-dev-fixtures/       # 可选开发/压测示例数据集插件（默认分离）
│   └── node-host/                 # 桌面端原子写盘、文件指纹监听与本地插件存储
└── .github/workflows/             # CI、跨平台桌面 Release 与 GitHub Pages 自动部署管线
```

---

## 开发与构建 · Development & Build

需要 **Node.js ≥ 22** 与 **pnpm 11**（仓库通过 `packageManager` 锁定版本）。

```bash
# 1. 安装依赖
pnpm install

# 2. 启动网页版开发服务器（默认 http://localhost:5173）
pnpm --filter @typetree/web dev

# 3. 构建全部工作区包与网页版产物（输出至 apps/web/dist）
pnpm build

# 4. 类型检查与全量单元测试
pnpm typecheck
pnpm test
pnpm --filter @typetree/web test

# 5. 打包桌面客户端（产物输出至 release/）
pnpm package:linux   # 生成 AppImage / .deb / .rpm（需安装 rpm、squashfs-tools、desktop-file-utils）
pnpm package:win     # 生成 Windows x64 NSIS .exe 安装包
```

---

## 许可证 · License

本项目依据 **[The Unlicense](UNLICENSE)** 发布至公共领域。

This is free and unencumbered software released into the public domain under **[The Unlicense](UNLICENSE)**.
