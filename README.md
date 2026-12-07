# antigravity-zh-cn

![Antigravity 中文汉化封面](assets/banner.jpg)

**Antigravity 桌面版简体中文汉化插件** —— 给 Antigravity（反重力）桌面 APP 换上中文界面：
翻译官方 Web UI 包、把原生菜单切成中文、词条可随时增补、**改完自动做结构级校验**、一键可还原。

> 同时也是一个标准的 **Antigravity 插件**（`plugin.json` + `hooks.json` + `skills/`），
> 可以直接装进 Antigravity 使用，也可以当普通开源项目用。
>
> **开源地址**：<https://github.com/duangbuduang/antigravity-zh-cn>（GitHub · 公开）
> · <https://gitee.com/duangbuduang/antigravity-zh-cn>（Gitee · 公开镜像）

---

## 效果

| 位置 | 效果 |
| --- | --- |
| 应用主界面 | 侧边栏、对话区、设置页、自动化、插件页均为简体中文 |
| 原生菜单 | 工作区 / 查看 / 窗口 等菜单随 Electron 界面语言切到 `zh-CN` |
| 设置页 | 屏幕标题、分区标题、选项说明、按钮文案全部中文 |
| 词典缺词 | 保留英文，**不会出错**，可以随时增量补词 |

## 原理

Antigravity 的界面不是打包在 Electron 里，而是由语言服务器
(`resources/bin/language_server.exe`) 在本地以 HTTPS 提供。语言服务器有一个官方开关：

    -web_bundle_path="": Directory or .zip holding the compiled web UI to serve,
                        in preference to the bundle compiled into this binary.

所以汉化不需要改那个 200MB+ 的二进制，只要：

1. **抓取** 原版 UI 包（`scripts/capture.mjs`）——从正在运行的 APP 上取一份干净副本；
2. **翻译**（`scripts/translate.mjs`）——**在源码层面**替换 UI 包里的界面文案；
3. **打补丁**（`scripts/patch-asar.mjs`）——给 `resources/app.asar` 里的语言服务器
   启动参数加上 `--web_bundle_path=<汉化包目录>`，并把 Electron 界面语言设为 `zh-CN`。

## 翻译规则：按位置判定，不按词黑名单

界面里同一个英文词往往既是**功能键**（路由、状态、比较）又是**展示文案**。
早期版本用「全局黑名单」保护功能键，结果展示用的那份也被一起挡住；
反过来黑名单漏判一次，就会把设置页路由改坏（曾把 `Provide Feedback` 当普通文案翻译，
直接导致设置项消失）。

现在的规则是**按 AST 位置逐个判定**：

| 位置 | 处理 | 例子 |
| --- | --- | --- |
| 展示属性 | 翻译 | `label` / `title` / `description` / `placeholder` / `aria-label` / `tooltip` |
| 组件文本子节点 | 翻译 | `createElement(VI, {...}, "Open")` → `"打开"` |
| 直接返回的文案 | 翻译 | `return "Queue"` → `return "排队"` |
| 赋值/三元里的整句 | 翻译 | `Ke = Ge ? "Modify permissions for ..." : "..."` |
| 模板字符串 | 整段或分块替换，保留插值 | `\`\${a} need the terminal sandbox...\`` |
| 设置导航 | 只**补** `label`，不动 `screen` | `{screen:"Appearance"} + label:"外观"` |
| 比较运算、`case` 标签、对象键、Map 键 | **永不翻译** | `case "Provide Feedback"` 保持原样 |

功能键与展示文案同名时（例如 `"General"` 既是设置页 id，又是标题），
两者分别判定：id 不动，展示那份翻译。

少数文案拿不到源码（服务端下发配置），走 **运行时补丁**（`core.mjs` 里的
`RUNTIME_PATCHES`），例如设置页顶部的「知识工作 / 软件开发」两块卡片文案。

运行时补丁有两种用途：

| 用途 | 做法 | 例子 |
| --- | --- | --- |
| **保住功能键** | 把关键字面量在源码里拆开，运行时值不变 | `"Err"+"or"`（错误类型名）、`"docu"+"mentation"`（Monaco 标识符） |
| **展示时才翻译** | 在渲染处套一层 `__AGY_ZH_T__()`，值本身不动 | 设置页分区标题、下拉框选项、开关组选项、配额与套餐文案 |

第二种是这批改动的关键：像 `"Default"`、`"General"` 这种词，既是路由键又是界面文案，
直接在源码里翻会把路由改坏；改成「渲染时再翻」，界面是中文、路由键还是英文，两边都不受影响。

## 改完必须过校验

`scripts/verify.mjs` 会把「原版 UI 包」和「生成的汉化包」做一次 **AST 级逐节点比对**：

- 节点数量、类型、顺序必须完全一致（代码结构没被改坏）；
- 每个**功能性**字符串必须逐字节保持原样；
- 每一个被改写的字符串必须能对上词典，且所在位置允许翻译。

任何一条不满足就以非零退出码失败，**不会**把坏包落盘给 APP 用。

```powershell
node scripts/translate.mjs   # 生成汉化包
node scripts/verify.mjs      # 结构级校验（必须 OK 才算通过）
node scripts/audit.mjs       # 覆盖率报告：哪些词条还没翻、为什么
```

## 快速开始

环境要求：Node.js 18+、已安装 Antigravity 桌面版。

```powershell
# 0. 进项目目录
cd <仓库根>

# 1. 一次性安装（抓包 -> 翻译 -> 校验 -> 打补丁）
node scripts/install.mjs

# 2. 重启 Antigravity，中文界面生效
```

作为 Antigravity 插件安装：

```powershell
node scripts/install-plugin.mjs
agy plugin enable antigravity-zh-cn
```

插件带一个 `SessionStart` 钩子：每次会话开始会自检补丁是否仍然有效，
APP 升级导致补丁失效时会自动重新抓包并重新打补丁。

## 路径说明

项目不写死任何本机绝对路径，运行时按环境变量推导：

| 用途 | 位置 | 说明 |
| --- | --- | --- |
| APP 安装目录 | `%LOCALAPPDATA%\Programs\antigravity` | 自动探测 |
| 原版 UI 包 | `%LOCALAPPDATA%\AntigravityZh\source` | 抓取后只读保留 |
| 汉化 UI 包 | `%LOCALAPPDATA%\AntigravityZh\webbundle` | 语言服务器实际提供的目录 |
| 原版备份 | `<仓库根>\backups` | `app.asar.<版本>.orig` |

手动探测（PowerShell）：

```powershell
$env:LOCALAPPDATA
Get-Item "$env:LOCALAPPDATA\Programs\antigravity\resources\app.asar"
```

路径可以在 `config.json` 里改，支持 `%LOCALAPPDATA%` / `%APPDATA%` 占位符。

## 维护词条

1. 编辑 `dict/zh-cn*.json`（纯 JSON：`"English": "简体中文"`）；
2. `node scripts/translate.mjs` 重新生成汉化包；
3. `node scripts/verify.mjs` 确认校验通过；
4. 重启 Antigravity。

想看当前版本还有哪些英文没翻、以及它们没翻的原因：

```powershell
node scripts/audit.mjs        # 覆盖率报告
node scripts/extract.mjs      # 抽取界面词条 -> extracted/app-ui-strings.json
```

## 目录结构

```
antigravity-zh-cn/
├── plugin.json          # Antigravity 插件清单
├── hooks.json           # SessionStart 自愈钩子
├── skills/zh-cn/        # 供智能体阅读的使用说明
├── scripts/             # 脚本分层
│   ├── core.mjs         # 翻译内核：位置判定 + 词典 + 运行时补丁
│   ├── capture.mjs      # 抓取原版 UI 包
│   ├── extract.mjs      # 抽取界面词条
│   ├── translate.mjs    # 生成汉化 UI 包（AST 级替换）
│   ├── verify.mjs       # 生成结果的结构级校验（必跑）
│   ├── audit.mjs        # 词典覆盖率报告
│   ├── patch-asar.mjs   # 注入 --web_bundle_path / 切语言 / 译原生菜单
│   ├── asar.mjs         # asar 读写（保持 unpacked 与 integrity 结构）
│   ├── install.mjs      # 一键安装
│   ├── install-plugin.mjs # 安装为 Antigravity 插件
│   ├── package.ps1     # 打包发布 zip
│   ├── selfheal.mjs     # 钩子自检与自愈
│   ├── status.mjs       # 状态检查
│   └── restore.mjs      # 还原官方原版
├── dict/                # 词典
├── assets/              # 插件图标 + README 封面 banner
├── extracted/           # 抽取结果（不入库）
└── backups/             # 原版备份（不入库）
```

## 在新电脑上复用

仓库里**不放**原版 UI 包和 `app.asar` 备份（体积大、且与机器相关），
新电脑上从零生成即可：

```powershell
git clone https://github.com/duangbuduang/antigravity-zh-cn.git
cd antigravity-zh-cn
npm install                 # 只有一个开发依赖：acorn
node scripts/install.mjs    # 抓取原版 UI 包 -> 翻译 -> 校验 -> 打补丁
# 重启 Antigravity，中文界面生效
```

装成 Antigravity 插件：

```powershell
node scripts/install-plugin.mjs
agy plugin enable antigravity-zh-cn
```

插件目录里必须带 `node_modules`（自愈钩子会在插件目录内跑 `translate.mjs` / `verify.mjs`，
需要 `acorn` 解析器），所以**先 `npm install` 再装插件**；发布 zip 不含 `node_modules`，
解压后同样要先 `npm install`。

所有机器差异都靠环境变量推导：`%LOCALAPPDATA%`（APP 安装目录、原版/汉化 UI 包目录）、
`%APPDATA%`（APP 用户数据），可在 `config.json` 里改，换机器不用改代码。

## 开源仓库地址

本项目已公开开源，GitHub 与 Gitee 上都是可直接克隆的公开仓库：

| 平台 | 地址 | 可见性 |
| --- | --- | --- |
| GitHub | <https://github.com/duangbuduang/antigravity-zh-cn> | 公开 |
| Gitee | <https://gitee.com/duangbuduang/antigravity-zh-cn> | 公开 |

克隆：

```powershell
git clone https://github.com/duangbuduang/antigravity-zh-cn.git
```

### 重新发布

#### Gitee（公开仓库）

重新发布到 Gitee：

```
https://gitee.com/duangbuduang/antigravity-zh-cn.git
```

重新发布（或发布到别的账号）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/publish-gitee.ps1 -Public  # 公开仓（本项目当前状态）
powershell -ExecutionPolicy Bypass -File scripts/publish-gitee.ps1          # 私有仓
```

令牌来源二选一：

1. `$env:GITEE_TOKEN`（在 <https://gitee.com/profile/personal_access_tokens> 创建，需要 `projects` 权限）；
2. **本机已经存好的 Gitee 凭据**（Windows 凭据管理器 / 任意 git credential helper）——
   脚本会自动取用，这一台机器上属于这种情况，所以直接跑就行。

脚本会用 Gitee API 建仓（默认 private，加 `-Public` 建公开仓），提交当前目录并推送，
最后打印克隆地址。令牌不进命令行，也不写进 remote url。

#### GitHub（公开仓库）

```powershell
$env:GITHUB_TOKEN = "<你的 token>"     # 需要 repo 权限
powershell -ExecutionPolicy Bypass -File scripts/publish.ps1 -Public
```

`publish.ps1` 用 GitHub API 建仓（加 `-Public` 建公开仓，不加则建私有仓），再推送当前分支。
推送凭据走**临时 askpass 助手**：令牌只进环境变量，不进命令行，也不写进 remote url。
GitHub 用 `github` remote、Gitee 用 `origin`，两个远程互不覆盖。

### 手动推送到任意已有仓库

```powershell
git remote add origin <你的仓库地址>
git push -u origin main
```

## 打包发布

```powershell
node scripts/package.ps1
```

在 `dist/` 生成 `antigravity-zh-cn-v<版本>.zip`（源码 + 词典 + 脚本，不含 `node_modules`）。
对方解压后 `npm install` 再 `node scripts/install.mjs` 即可。

## 还原

```powershell
node scripts/restore.mjs
```

会把 `resources/app.asar` 换回备份的原版，重启 Antigravity 即恢复英文界面。

## 已知限制

- 词典覆盖的是**已抽取到的界面文案**，个别动态文案（例如服务端下发的专有名词）仍为英文；
- 状态类单词（`idle` / `pending` / `failed` 等）故意保持英文，它们是功能键；
- APP 升级后词典可能过期，用 `extract.mjs` 重新抽取并补词即可；
- 本补丁只作用于桌面 APP（Hub），不涉及 Antigravity IDE；
- 需要用户级安装权限（APP 装在 `%LOCALAPPDATA%` 下，无需管理员）；
- 打补丁时若 Antigravity 仍在运行，`app.asar` 可能被占用导致替换失败——脚本会重试并提示。

## 许可

MIT，见 [LICENSE](./LICENSE)。
