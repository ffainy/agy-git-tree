<div align="center">
  <img src="./assets/logo.svg" alt="AGY Git Tree Logo" width="112" height="112" />
  <h1>AGY Git Tree</h1>
  <p><em>在 Antigravity 右侧辅助面板里，安放一棵安静、只读、一眼看清改动的 Git 文件树。</em></p>
  <p><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>
</div>

在 Antigravity 里推进代码改动时，很多时候并不想为了确认改了哪几个文件、瞄一眼 Diff 或抄个文件路径，就来回切去外部 IDE 或终端。**AGY Git Tree** 把这件高频小事顺手留在右侧辅助面板里：一边聊着天、一边随时展开工作区目录树，点未改动文件直接看预览，点改动文件直接看双行号 Unified Diff，顺手一键把 `@relative/path` 贴回对话；全程严格只读，不碰暂存区也不改工作区，面板合上时自动停表休眠，安静待在旁边不抢戏。

---

## 它能给你带来什么

- **原生侧栏视感与 Git 状态目录树**：视觉对齐 Antigravity 原生文件查看器——无框一体顶栏、细线描边语义目录与常见文件类型纯内联 SVG 图标、比例无衬线 UI 排版；实时以柔和单字母标注 `M`（修改）、`A`（暂存新增）、`U`（未跟踪）、`D`（删除，含本地已删但仍在 `HEAD` 中的虚拟目录节点）、`R`（重命名）与 `C`（冲突），并将变更计数冒泡汇聚到父目录。
- **顺手筛选、即点即看与手动分栏**：支持一键仅看变更文件、切换显示 `.gitignore` 忽略项、实时路径过滤与全部展开/折叠；点击未改动或忽略文件直出只读**预览**（源码带行号、图片直观预览、大文件/二进制安全截断保护），点击改动文件直出双行号 **Unified Diff** 与增删行数统计，支持 `Diff / Preview`、自动换行与**手动切换上下 / 左右分栏**（左右分栏对齐原生左预览右文件树布局，并分别记忆拖拽比例）。
- **一键复制 `@path` 引用**：目录树每行与详情头部均自带复制按钮，一键复制 `@relative/path`（含空格路径自动加引号），直接贴进 Antigravity 对话上下文。
- **严格只读，零打扰低功耗**：所有 Git 调用仅限只读查询（`rev-parse` / `status` / `diff`），且 `sidecar.json` 显式声明 `allows_user_interactions: false`；后端由 `fs.watch` 监听工作区与 `.git` 关键引用，前端受 `document.visibilityState` 门控，隐藏面板时自动暂停轮询，零额外 RPC 或配额开销。
- **苔藓深林视感与顶栏单色图标**：内置苔藓深林绿暗色色盘与滚动条风格，并提供 `assets/toolbar-icon.svg` 单色线性顶栏图标——搭配 `Hakiaura` 右上角通用插件钉选栏时自动以内联 `<svg>` 继承 `currentColor`，与原生按钮无缝对齐（常态苔藓灰绿 / 悬停亮雾白 / 激活态翡翠绿）。

---

## 安装与技术速览

- **环境要求**：Node.js `22+`（纯 ESM + 官方 `sidecar_sdk`，零构建、零外部 npm 依赖）。
- **校验、安装与测试**：

```bash
agy plugin validate --strict .   # 校验插件清单与 Sidecar 配置
agy plugin install .             # 安装到本地 Antigravity 插件目录
npm test                         # 运行单元测试与 Sidecar 集成测试
```

- **本地开发挂载**：在 `~/.gemini/config/plugins.json` 中直挂源码父目录（Windows 下 Antigravity Language Server 会跳过 NTFS Junction，勿用 `mklink /J`）：

```json
{
  "entries": [
    {
      "path": "G:/_dev",
      "include_only": ["agy-git-tree"]
    }
  ]
}
```

- **内部结构**：
  - `plugin.json`：插件清单与元数据
  - `assets/`：同系列晶面徽标（`logo.svg`）与顶栏单色线性图标（`toolbar-icon.svg`）
  - `sidecars/git_tree/`：`sidecar.json`（Aux Pane UI 声明）、`main.mjs`（HTTP API 与 `fs.watch`）、`git.mjs`（只读 Git 状态与目录树构建）、`diff.mjs`（只读预览与 Unified Diff）、`security.mjs`（根目录注册与路径穿越校验）、`public/`（零构建前端界面）
  - `tests/git-tree.test.mjs`：解析器、安全边界、真实 Git 仓库与 Sidecar HTTP 集成测试
