<div align="center">
  <img src="./assets/logo.svg" alt="AGY Git Tree Logo" width="112" height="112" />
  <h1>AGY Git Tree</h1>
  <p><em>Tuck a quiet, strictly read-only Git file tree and diff viewer into Antigravity's auxiliary pane.</em></p>
  <p><a href="./README.md">简体中文</a> · <strong>English</strong></p>
</div>

When iterating on code inside Antigravity, you shouldn't have to bounce back and forth to an external IDE or terminal just to check which files changed, skim a diff, or grab a file path. **AGY Git Tree** keeps that everyday loop right inside the auxiliary pane: glance at your workspace tree while chatting, click any clean file for a read-only preview, click any modified file for a dual-gutter Unified Diff, and copy `@relative/path` mentions straight back into the prompt. Every operation is strictly read-only — it never touches your index or working tree, pauses automatically when hidden, and stays out of your way.

---

## What It Brings

- **Native-Aligned Git Directory Tree**: Visually aligned with Antigravity's native file viewer — borderless single-canvas header, proportional sans-serif UI typography, and inline SVG outline icons for semantic folders and common file types; clean colored letters for `M` (modified), `A` (staged added), `U` (untracked), `D` (deleted, including virtual folders removed from disk but still present in `HEAD`), `R` (renamed), and `C` (conflict), with change counts bubbled up to parent directories.
- **Filtering, Instant Preview, Diff & Manual Split Layout**: Toggle changed-files-only view, toggle `.gitignore` entries, filter paths in real time, and expand or collapse all folders in one click. Clean or ignored files open in a read-only **Preview** (numbered source lines, inline image preview, and binary/size guards); modified files open directly in a dual-gutter **Unified Diff** with insertion/deletion stats, `Diff / Preview` and word-wrap toggles, plus a manual **top-bottom / side-by-side split** toggle (mirroring native preview-left, tree-right layout with per-orientation persisted ratios).
- **One-Click `@path` Copy**: Every tree row and detail header carries a copy button that puts `@relative/path` (auto-quoted when paths contain spaces) onto your clipboard for immediate chat references.
- **Strictly Read-Only & Visibility-Gated**: Runs only read-only Git queries (`rev-parse` / `status` / `diff`) with `allows_user_interactions: false` declared in `sidecar.json`; the backend watches workspace files and key `.git` refs via `fs.watch`, while the frontend pauses polling whenever `document.visibilityState` is hidden — zero extra RPC or quota overhead.
- **Mossy Forest Palette & Monochrome Toolbar Icon**: Styled with a restrained mossy dark-forest palette and matching scrollbars, and bundled with a `currentColor` monochrome `assets/toolbar-icon.svg` that seamlessly snaps into `Hakiaura`'s top-right toolbar pin bar alongside native icons (idle mossy gray-green / hover mist-white / active emerald).

---

## Installation & Technical Overview

- **Requirement**: Node.js `22+` (pure ESM + official `sidecar_sdk`, zero build step, zero external npm dependencies).
- **Validate, Install & Test**:

```bash
agy plugin validate --strict .   # Validate manifest and sidecar configuration
agy plugin install .             # Install into local Antigravity plugins directory
npm test                         # Run unit and Sidecar integration tests
```

- **Local Development Mounting**: Point `~/.gemini/config/plugins.json` directly at the source parent directory (avoid `mklink /J` on Windows, as Antigravity Language Server skips NTFS Junctions):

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

- **Internal Structure**:
  - `plugin.json`: Plugin manifest and metadata
  - `assets/`: Series-aligned faceted emblem (`logo.svg`) and monochrome toolbar icon (`toolbar-icon.svg`)
  - `sidecars/git_tree/`: `sidecar.json` (Aux Pane UI declaration), `main.mjs` (HTTP API & `fs.watch`), `git.mjs` (read-only Git status & tree builder), `diff.mjs` (read-only preview & Unified Diff), `security.mjs` (root registration & path-traversal guard), and `public/` (zero-build frontend UI)
  - `tests/git-tree.test.mjs`: Parser, security boundary, real Git repository, and Sidecar HTTP integration tests
