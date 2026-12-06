# AGY Git Tree

在 Antigravity 右侧辅助面板（Aux Pane）里加一个**只读**的工作区文件树，带 Git 状态标记、文件预览和 Diff 查看。

零外部 npm 依赖，只用 Node.js 22+ 内置模块和 Antigravity 的 `sidecar_sdk`。所有 Git 命令均为只读（`rev-parse` / `status` / `diff`），不会改动工作区或暂存区。

## 能做什么

- **带 Git 状态的文件树**：显示 `M`（修改）、`A`（暂存新增）、`U`（未跟踪）、`D`（删除，包含已删除但仍在 `HEAD` 中的目录）、`R`（重命名）、`C`（冲突），并把状态冒泡显示到父目录。
- **筛选与浏览**：支持只看变更（`Changes`）、切换显示 `.gitignore` 忽略项（`Show ignored`）、按文件名/路径实时搜索，以及一键全部展开/折叠。
- **点击直接看内容**：
  - 点未改动或被忽略的文件：直接打开**预览**（文本带行号、图片直接预览，大文件/二进制给出提示）。
  - 点有改动的文件：直接打开 **Diff**（双行号 unified diff + 增删行数统计），顶部可在 `Diff / Preview` 之间切换。
- **一键复制引用路径**：文件树每行和详情页顶部都有复制按钮，点击复制 `@relative/path`，方便直接贴进对话里引用。
- **自动刷新**：监听工作区文件与 `.git` 关键引用变更，面板隐藏时自动暂停轮询。

## 安装

克隆仓库后，通过 `agy` CLI 安装：

```bash
agy plugin install /path/to/agy-git-tree
```

或者在 `~/.gemini/config/plugins.json` 中直挂源码目录：

```json
{
  "entries": [
    {
      "path": "/path/to/agy-plugins",
      "include_only": ["agy-git-tree"]
    }
  ]
}
```

> Windows 下不要用 `mklink /J` 挂进 `~/.gemini/config/plugins/`，Antigravity 会跳过 NTFS Junction。

安装并启用后，在 Antigravity 右侧辅助面板里切到 **Git Tree** 就能看到当前工作区目录树。

## 运行测试

```bash
npm test
```
