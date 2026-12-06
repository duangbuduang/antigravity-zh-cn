---
name: zh-cn
description: >-
  使用 Antigravity 简体中文汉化补丁。用于翻译界面词条、更新词典、检查汉化状态、
  还原官方原版，或排查「界面还是英文 / 菜单项消失」的问题。
---

# Antigravity 简体中文汉化

本插件为 Antigravity 桌面版（Hub APP）提供简体中文界面补丁。

## 工作原理

Antigravity 的界面由语言服务器（`language_server.exe`）在本地以 HTTPS 提供，
官方为此预留了 `-web_bundle_path` 开关：**指定该参数后，语言服务器会从本地目录
（或 zip）提供编译好的 Web UI，替代内嵌在二进制里的版本**。

汉化因此不需要改动 200MB+ 的语言服务器二进制：

1. 从运行中的 APP 抓取一份原版 UI 包（`scripts/capture.mjs`）；
2. 用 acorn 做 AST 级替换，把界面文案换成中文（`scripts/translate.mjs`）；
3. 给 APP 的 `resources/app.asar` 注入 `--web_bundle_path=<汉化包目录>`，
   并把 Electron 界面语言切到 `zh-CN`（`scripts/patch-asar.mjs`）。

**不要在运行时改 DOM。** 早期版本注入脚本替换文本节点，干扰了 React 渲染，
导致侧边栏「自动化 / 插件」入口和部分设置项消失。现在改为源码级替换，
界面原生就是中文，渲染行为不受任何影响。

## 翻译规则：按位置判定

同一个英文词可能既是功能键（路由、状态、比较）又是展示文案，
所以判定必须**逐个 AST 位置**做，而不是全局黑名单：

- 展示属性（`label` / `title` / `description` / `placeholder` / `aria-label` 等）：翻译；
- 组件文本子节点、`return` 文案、整句赋值、模板字符串：翻译；
- 比较运算、`case` 标签、对象键、Map 键、功能性属性值：**永不翻译**；
- 设置导航只**补** `label`，不动 `screen` 键。

服务端下发的文案走 `core.mjs` 里的 `RUNTIME_PATCHES`（运行时补丁）。

## 常用操作

| 目的 | 命令 |
| --- | --- |
| 查看当前状态 | `node scripts/status.mjs` |
| 全量安装（抓取→翻译→校验→打补丁） | `node scripts/install.mjs` |
| 仅刷新词条（不重新抓包） | `node scripts/translate.mjs` |
| **校验生成结果（必跑）** | `node scripts/verify.mjs` |
| 词典覆盖率报告 | `node scripts/audit.mjs` |
| 提取当前版本的界面词条 | `node scripts/extract.mjs` |
| 还原官方原版 | `node scripts/restore.mjs` |

## 新增/修改词条

1. 编辑 `dict/zh-cn*.json`（英文 → 简体中文，纯 JSON 对象）；
2. 运行 `node scripts/translate.mjs` 重新生成汉化包；
3. 运行 `node scripts/verify.mjs`，必须显示 `result: OK`；
4. 重启 Antigravity 生效。

`SessionStart` 钩子会在每次会话开始时自检：若 APP 升级导致补丁失效，
会自动重新抓包并重新打补丁。

## 排障

- **界面仍是英文**：确认 `node scripts/status.mjs` 显示 `Patched: yes`，
  并检查语言服务器日志里是否出现
  `Serving UI bundle from filesystem: <目录>`；
  没有这行说明 `--web_bundle_path` 没注入成功。
- **界面出现异常 / 菜单项缺失**：`node scripts/restore.mjs` 一键还原官方原版，
  再用 `node scripts/install.mjs` 重新安装（词典会保留）。
- **校验不通过**：`verify.mjs` 会指出是哪个字符串、在哪个位置被误改；
  先看 `core.mjs` 的 `DISPLAY_PROPS` / `FUNCTIONAL_PROPS` 分类是否需要调整。
- **打补丁报文件被占用**：完全退出 Antigravity（含托盘图标）后重试。
- **想换语言**：修改 `config.json` 里的 `locale` 字段（`zh-CN` / `en-US`）。
