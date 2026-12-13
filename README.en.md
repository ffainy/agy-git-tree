<div align="center">
  <img src="./assets/logo.svg" alt="AGY Git Tree Logo" width="112" height="112" />
  <h1>AGY Git Tree</h1>
  <p><em>A read-only workspace file tree with Git status indicators, preview, and diff viewer in Antigravity's auxiliary pane.</em></p>
  <p><a href="./README.md">简体中文</a> · <strong>English</strong></p>
</div>

**AGY Git Tree** adds a lightweight, **strictly read-only** workspace directory tree to the Antigravity desktop auxiliary pane (Aux Pane). Built with zero external npm dependencies using only Node.js 22+ built-in modules and the official `sidecar_sdk`, every Git command it runs is read-only (`rev-parse` / `status` / `diff`), and its `sidecar.json` explicitly declares `allows_user_interactions: false` — it never modifies your working tree or staging area.

---

## Features

- **Git-Aware Directory Tree**: Displays `M` (modified), `A` (added), `U` (untracked), `D` (deleted, including virtual nodes for directories removed from disk but still in `HEAD`), `R` (renamed), and `C` (conflict) statuses, bubbling change counts up to parent folders.
- **Filtering & Navigation**: Toggle changed files only (`Changes`), toggle `.gitignore` entries (`Show ignored`), filter paths in real time, and expand or collapse all folders in one click.
- **Instant Preview & Diff**:
  - Click an unchanged or ignored file to open a read-only **Preview** (numbered source lines, inline image preview, and safe binary/size guards).
  - Click a modified file to open a dual-gutter **Unified Diff** with insertion/deletion stats, quick switching between `Diff / Preview`, and line-wrap toggle.
- **One-Click `@path` Mention Copy**: Every tree row and detail header includes a copy button that copies `@relative/path` (automatically quoted if paths contain spaces) ready to paste into chat.
- **Visibility-Gated Auto-Refresh**: Watches workspace files and key `.git` refs via `fs.watch` on the backend while gating frontend polling on `document.visibilityState`, pausing automatically when the pane is hidden with zero extra RPC or quota overhead.

---

## Installation

Clone the repository and enable it using either method:

**Option 1: Mount directly via `~/.gemini/config/plugins.json` (Recommended)**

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

**Option 2: Install via `agy` CLI**

```bash
agy plugin install /path/to/agy-git-tree
```

> On Windows, do not use `mklink /J` inside `~/.gemini/config/plugins/`: Antigravity's plugin scanner skips NTFS Junctions.

Once enabled, switch to **Git Tree** in the Antigravity right auxiliary pane.

---

## Structure & Verification

```text
agy-git-tree/
├── plugin.json                        # Plugin manifest
├── assets/logo.svg                    # Plugin emblem
├── sidecars/git_tree/
│   ├── sidecar.json                   # Aux Pane UI sidecar manifest
│   ├── main.mjs                       # HTTP API & fs.watch manager
│   ├── git.mjs                        # Read-only Git status & tree builder
│   ├── diff.mjs                       # File preview & unified diff generator
│   ├── security.mjs                   # Root registration & path-traversal guard
│   └── public/                        # Zero-build frontend UI
└── tests/git-tree.test.mjs            # Unit & integration tests
```

```bash
npm test                         # Run unit and Sidecar integration tests
agy plugin validate --strict .   # Validate manifest and sidecar configuration
```
