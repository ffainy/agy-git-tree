<div align="center">
  <img src="./assets/logo.svg" alt="AGY Git Tree Logo" width="112" height="112" />
  <h1>AGY Git Tree</h1>
  <p><em>在 Antigravity 右侧辅助面板里，安放一棵只读、带 Git 状态与 Diff 预览的工作区文件树。</em></p>
  <p><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>
</div>

**AGY Git Tree** 为 Antigravity 桌面端右侧辅助面板（Aux Pane）提供一个轻量、**严格只读**的工作区目录树。零外部 npm 依赖，纯 Node.js 22+ 内置模块搭配官方 `sidecar_sdk`；所有 Git 命令仅做只读查询（`rev-parse` / `status` / `diff`），且 `sidecar.json` 显式声明 `allows_user_interactions: false`，不会改动工作区或暂存区。

---

## 核心功能

- **带 Git 状态标记的目录树**：实时展示 `M`（修改）、`A`（暂存新增）、`U`（未跟踪）、`D`（删除，含已删除但仍在 `HEAD` 中的虚拟目录节点）、`R`（重命名）、`C`（冲突），并将变更计数冒泡汇聚至父目录。
- **灵活筛选与浏览**：支持只看变更文件（`Changes`）、切换显示 `.gitignore` 忽略项（`Show ignored`）、按文件名/路径关键词实时过滤，以及一键全部展开/折叠。
- **即点即看预览与 Diff**：
  - 点击未改动或被忽略文件：直接打开只读**预览**（文本带行号、图片直观预览，超大文件或二进制文件安全提示与截断保护）。
  - 点击改动文件：直接打开双行号 **Unified Diff** 与增删行数统计，顶部可随时在 `Diff / Preview` 间切换，并支持自动换行切换。
- **一键复制引用路径**：文件树每行与详情头部均提供复制按钮，一键复制 `@relative/path`（含空格路径自动加引号），直接贴进对话上下文。
- **低功耗自动刷新**：后端 `fs.watch` 监听工作区及 `.git` 关键引用变化，前端受 `document.visibilityState` 门控，面板隐藏时自动暂停轮询，零额外 RPC 或配额开销。

---

## 安装与挂载

克隆仓库到本地后，任选一种方式启用：

**方式一：在 `~/.gemini/config/plugins.json` 中直挂源码目录（推荐）**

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

**方式二：通过 `agy` CLI 安装**

```bash
agy plugin install /path/to/agy-git-tree
```

> Windows 下切勿使用 `mklink /J` 挂进 `~/.gemini/config/plugins/`，Antigravity Language Server 的插件扫描会跳过 NTFS Junction。

安装并启用后，在 Antigravity 右侧辅助面板切换到 **Git Tree** 即可使用。

---

## 目录结构与验证

```text
agy-git-tree/
├── plugin.json                        # 插件清单
├── assets/logo.svg                    # 插件图标
├── sidecars/git_tree/
│   ├── sidecar.json                   # Aux Pane UI Sidecar 声明
│   ├── main.mjs                       # HTTP API 与 fs.watch 管理
│   ├── git.mjs                        # 只读 Git 状态与目录树构建
│   ├── diff.mjs                       # 文件预览与 Unified Diff 生成
│   ├── security.mjs                   # 根目录注册与路径穿越校验
│   └── public/                        # 零构建前端界面
└── tests/git-tree.test.mjs            # 单元与集成测试
```

```bash
npm test                         # 运行单元测试与 Sidecar 集成测试
agy plugin validate --strict .   # 校验插件清单与 Sidecar 配置
```
