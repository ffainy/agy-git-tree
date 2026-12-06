(function () {
  const $ = (id) => document.getElementById(id);

  const STORAGE_KEYS = {
    changesOnly: 'agyGitTree.changesOnly',
    showIgnored: 'agyGitTree.showIgnored',
    wrapLines: 'agyGitTree.wrapLines',
    splitRatio: 'agyGitTree.splitRatio',
  };

  function readBoolPref(key, fallback = false) {
    try {
      const val = localStorage.getItem(key);
      if (val === null) return fallback;
      return val === '1';
    } catch {
      return fallback;
    }
  }

  function writePref(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {}
  }

  const state = {
    roots: [],
    activeRoot: null,
    treeData: null,
    version: 0,
    filterText: '',
    changesOnly: readBoolPref(STORAGE_KEYS.changesOnly, false),
    showIgnored: readBoolPref(STORAGE_KEYS.showIgnored, false),
    wrapLines: readBoolPref(STORAGE_KEYS.wrapLines, false),
    splitRatio: Number.parseFloat(localStorage.getItem(STORAGE_KEYS.splitRatio) || '0.52') || 0.52,
    expandedByRoot: new Map(),
    filterCollapsed: new Set(),
    selectedNode: null,
    detailMode: 'preview', // 'preview' | 'diff'
    detailMaximized: false,
    detailData: null,
    loadingTree: false,
    pollTimer: null,
    checkingVersion: false,
  };

  // ---------------------------------------------------------------------------
  // Theme Sync (Light / Dark contrast detection)
  // ---------------------------------------------------------------------------
  function parseRgb(colorStr) {
    const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(colorStr || '');
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function syncThemeContrast() {
    requestAnimationFrame(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const rootBg = getComputedStyle(document.documentElement).backgroundColor;
      const rgb = parseRgb(bodyBg) || parseRgb(rootBg);
      if (!rgb) return;
      const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      document.documentElement.setAttribute('data-theme', luminance > 0.55 ? 'light' : 'dark');
    });
  }

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'theme-change') {
      syncThemeContrast();
    }
  });
  syncThemeContrast();

  // ---------------------------------------------------------------------------
  // API Helper
  // ---------------------------------------------------------------------------
  async function apiPost(path, body = {}) {
    const sidecar = window.sidecar;
    if (sidecar && typeof sidecar.fetch === 'function') {
      const res = await sidecar.fetch(path, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      return json;
    }

    const token = new URLSearchParams(window.location.search).get('token');
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-Sidecar-Token'] = token;

    const res = await fetch(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
    return json;
  }

  // ---------------------------------------------------------------------------
  // Utilities & Icons
  // ---------------------------------------------------------------------------
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2000);
  }

  function escapeChatMention(relPath) {
    const clean = String(relPath || '');
    return /\s/.test(clean) ? `@"${clean}"` : `@${clean}`;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function createSvgEl(paths, { viewBox = '0 0 16 16', width = 14, height = 14, color = 'currentColor' } = {}) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('fill', 'none');
    for (const def of paths) {
      const el = document.createElementNS(ns, def.tag || 'path');
      for (const [k, v] of Object.entries(def.attrs)) {
        el.setAttribute(k, v === 'COLOR' ? color : v);
      }
      svg.appendChild(el);
    }
    return svg;
  }

  function createChevronIcon() {
    return createSvgEl([
      {
        tag: 'path',
        attrs: {
          d: 'M6 4l4 4-4 4',
          stroke: 'currentColor',
          'stroke-width': '1.65',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      },
    ], { width: 14, height: 14 });
  }

  function createBranchIcon() {
    return createSvgEl([
      { tag: 'circle', attrs: { cx: '4.5', cy: '4', r: '1.6', stroke: 'currentColor', 'stroke-width': '1.5' } },
      { tag: 'circle', attrs: { cx: '4.5', cy: '12', r: '1.6', stroke: 'currentColor', 'stroke-width': '1.5' } },
      { tag: 'circle', attrs: { cx: '11.5', cy: '6', r: '1.6', stroke: 'currentColor', 'stroke-width': '1.5' } },
      {
        tag: 'path',
        attrs: {
          d: 'M4.5 5.6v4.8M11.5 7.6c0 2.3-2.3 2.4-7 2.4',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linecap': 'round',
        },
      },
    ], { width: 13, height: 13 });
  }

  function createEmptyTreeIcon() {
    return createSvgEl([
      {
        tag: 'path',
        attrs: {
          d: 'M2.25 4A1.5 1.5 0 0 1 3.75 2.5h3l1.3 1.4h4.2a1.5 1.5 0 0 1 1.5 1.5v6.85a1.5 1.5 0 0 1-1.5 1.5H3.75a1.5 1.5 0 0 1-1.5-1.5V4Z',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linejoin': 'round',
        },
      },
    ], { width: 28, height: 28 });
  }

  const EXT_COLORS = {
    js: '#eab308',
    mjs: '#eab308',
    cjs: '#eab308',
    ts: '#3b82f6',
    tsx: '#38bdf8',
    jsx: '#38bdf8',
    json: '#a3e635',
    md: '#60a5fa',
    css: '#c084fc',
    scss: '#c084fc',
    html: '#f97316',
    py: '#38bdf8',
    rs: '#fb923c',
    go: '#22d3ee',
    svg: '#f472b6',
    png: '#f472b6',
    jpg: '#f472b6',
    jpeg: '#f472b6',
    webp: '#f472b6',
    yml: '#94a3b8',
    yaml: '#94a3b8',
    ps1: '#38bdf8',
    sh: '#4ade80',
  };

  function createNodeIcon(node, expanded) {
    if (node.isDirectory) {
      const color = expanded ? '#eab308' : '#9ca3af';
      if (expanded) {
        return createSvgEl([
          {
            tag: 'path',
            attrs: {
              d: 'M1.5 3.75A1.25 1.25 0 0 1 2.75 2.5h3.1l1.2 1.4h6.2A1.25 1.25 0 0 1 14.5 5.15V6H4.1a1.2 1.2 0 0 0-1.15.86L1.5 11.75V3.75Z',
              fill: 'COLOR',
              opacity: '0.88',
            },
          },
          {
            tag: 'path',
            attrs: {
              d: 'M3.35 7.2h11.3a.85.85 0 0 1 .82 1.09l-1.26 4.35a1.25 1.25 0 0 1-1.2.9H2.2a.85.85 0 0 1-.82-1.08l1.2-4.4a1.2 1.2 0 0 1 .77-.86Z',
              fill: 'COLOR',
              opacity: '0.68',
            },
          },
        ], { width: 16, height: 16, color });
      }
      return createSvgEl([
        {
          tag: 'path',
          attrs: {
            d: 'M1.75 3A1.25 1.25 0 0 0 .5 4.25v8A1.25 1.25 0 0 0 1.75 13.5h12.5a1.25 1.25 0 0 0 1.25-1.25v-6.5A1.25 1.25 0 0 0 14.25 4.5H7.6L6.35 3.15A1.25 1.25 0 0 0 5.45 3H1.75Z',
            fill: 'COLOR',
            opacity: '0.85',
          },
        },
      ], { width: 16, height: 16, color });
    }

    const dotIdx = node.name.lastIndexOf('.');
    const ext = dotIdx >= 0 ? node.name.slice(dotIdx + 1).toLowerCase() : '';
    const color = EXT_COLORS[ext] || 'currentColor';
    return createSvgEl([
      {
        tag: 'path',
        attrs: {
          d: 'M3.25 2A1.25 1.25 0 0 0 2 3.25v9.5A1.25 1.25 0 0 0 3.25 14h9.5A1.25 1.25 0 0 0 14 12.75V5.75L10.25 2h-7Z',
          stroke: 'COLOR',
          'stroke-width': '1.35',
          'stroke-linejoin': 'round',
        },
      },
      {
        tag: 'path',
        attrs: {
          d: 'M10 2v3.75h3.75',
          stroke: 'COLOR',
          'stroke-width': '1.35',
          'stroke-linejoin': 'round',
        },
      },
    ], { width: 15, height: 15, color });
  }

  // ---------------------------------------------------------------------------
  // Tree Filtering & Rendering
  // ---------------------------------------------------------------------------
  function getExpandedSet() {
    if (!state.activeRoot) return new Set();
    let set = state.expandedByRoot.get(state.activeRoot);
    if (!set) {
      set = new Set();
      state.expandedByRoot.set(state.activeRoot, set);
    }
    return set;
  }

  function isFilterActive() {
    return state.changesOnly || state.filterText.trim().length > 0;
  }

  function filterNode(node, queryLower, changesOnly) {
    const isChangedFile = !node.isDirectory && Boolean(node.status && node.status !== 'ignored');

    if (!node.isDirectory) {
      if (changesOnly && !isChangedFile) return null;
      if (queryLower) {
        const hay = node.relPath.toLowerCase();
        if (!hay.includes(queryLower)) return null;
      }
      return node;
    }

    const selfMatchesQuery = queryLower ? node.relPath.toLowerCase().includes(queryLower) : false;
    const nextChildren = [];
    for (const child of node.children || []) {
      const filteredChild = filterNode(child, selfMatchesQuery ? '' : queryLower, changesOnly);
      if (filteredChild) nextChildren.push(filteredChild);
    }

    if (nextChildren.length === 0) {
      if (changesOnly) return null;
      if (queryLower && !selfMatchesQuery) return null;
    }

    return {
      ...node,
      children: nextChildren,
    };
  }

  function renderHeader() {
    const rootInfo = state.roots.find((r) => r.path === state.activeRoot);
    const wsNameEl = $('ws-name');
    const wsSelect = $('ws-select');

    if (state.roots.length > 1) {
      wsNameEl.hidden = true;
      wsSelect.hidden = false;
      wsSelect.textContent = '';
      for (const r of state.roots) {
        const opt = document.createElement('option');
        opt.value = r.path;
        opt.textContent = r.name;
        opt.selected = r.path === state.activeRoot;
        wsSelect.appendChild(opt);
      }
      wsSelect.title = state.activeRoot || '';
    } else {
      wsSelect.hidden = true;
      wsNameEl.hidden = false;
      wsNameEl.textContent = rootInfo ? rootInfo.name : 'No workspace open';
      wsNameEl.title = rootInfo ? rootInfo.path : '';
    }

    const branchBadge = $('branch-badge');
    const statsBtn = $('stats-pill-btn');
    const data = state.treeData;

    if (data && data.isGitRepo && data.branch) {
      const b = data.branch;
      let label = b.branch || 'HEAD';
      if (b.ahead > 0) label += ` ↑${b.ahead}`;
      if (b.behind > 0) label += ` ↓${b.behind}`;
      branchBadge.textContent = '';
      branchBadge.appendChild(createBranchIcon());
      const span = document.createElement('span');
      span.className = 'branch-badge-text';
      span.textContent = label;
      branchBadge.appendChild(span);
      branchBadge.title = b.upstream ? `${b.branch} → ${b.upstream}` : b.branch;
      branchBadge.hidden = false;
    } else if (data && !data.isGitRepo) {
      branchBadge.textContent = 'No Git';
      branchBadge.title = 'Not a Git repository';
      branchBadge.hidden = false;
    } else {
      branchBadge.hidden = true;
    }

    if (data && data.isGitRepo && data.counts && data.counts.total > 0) {
      const c = data.counts;
      statsBtn.textContent = '';
      const addCount = (c.A || 0) + (c.U || 0);
      const modCount = (c.M || 0) + (c.R || 0) + (c.C || 0);
      const delCount = c.D || 0;
      if (modCount > 0) {
        const s = document.createElement('span');
        s.className = 'stat-chip-M';
        s.textContent = `M:${modCount}`;
        statsBtn.appendChild(s);
      }
      if (addCount > 0) {
        const s = document.createElement('span');
        s.className = 'stat-chip-A';
        s.textContent = `+:${addCount}`;
        statsBtn.appendChild(s);
      }
      if (delCount > 0) {
        const s = document.createElement('span');
        s.className = 'stat-chip-D';
        s.textContent = `D:${delCount}`;
        statsBtn.appendChild(s);
      }
      statsBtn.classList.toggle('active', state.changesOnly);
      statsBtn.hidden = false;
    } else {
      statsBtn.hidden = true;
    }

    $('changes-only-btn').classList.toggle('active', state.changesOnly);
    $('ignored-btn').classList.toggle('active', state.showIgnored);
    $('wrap-btn').classList.toggle('active', state.wrapLines);
    $('refresh-btn').classList.toggle('spinning', state.loadingTree);
    $('filter-clear-btn').hidden = state.filterText.length === 0;
  }

  function createEmptyNotice(text) {
    const empty = document.createElement('div');
    empty.className = 'tree-empty';
    const iconWrap = document.createElement('span');
    iconWrap.className = 'tree-empty-icon';
    iconWrap.appendChild(createEmptyTreeIcon());
    const msg = document.createElement('span');
    msg.textContent = text;
    empty.appendChild(iconWrap);
    empty.appendChild(msg);
    return empty;
  }

  function renderTree() {
    renderHeader();
    const container = $('tree-root');
    const banner = $('tree-status-banner');
    container.textContent = '';

    if (!state.activeRoot) {
      banner.hidden = true;
      container.appendChild(createEmptyNotice('Open a workspace folder in Antigravity to inspect its files.'));
      return;
    }

    if (!state.treeData) {
      banner.hidden = true;
      container.appendChild(createEmptyNotice(state.loadingTree ? 'Scanning workspace...' : 'Loading...'));
      return;
    }

    if (state.treeData.truncated) {
      banner.hidden = false;
      banner.textContent = 'Large workspace truncated at 15,000 entries.';
    } else {
      banner.hidden = true;
    }

    const queryLower = state.filterText.trim().toLowerCase();
    const filteredRoot = filterNode(state.treeData.tree, queryLower, state.changesOnly);
    const children = filteredRoot ? filteredRoot.children : [];

    if (children.length === 0) {
      container.appendChild(createEmptyNotice(
        state.changesOnly
          ? 'Working tree is clean — no uncommitted changes.'
          : 'No matching files.',
      ));
      return;
    }

    const expandedSet = getExpandedSet();
    const forcedExpand = isFilterActive();
    const fragment = document.createDocumentFragment();

    function renderBranch(nodes, depth) {
      for (const node of nodes) {
        const isExpanded = node.isDirectory
          ? (forcedExpand ? !state.filterCollapsed.has(node.relPath) : expandedSet.has(node.relPath))
          : false;

        const row = document.createElement('div');
        row.className = 'tree-row';
        row.setAttribute('role', 'treeitem');
        if (node.isDirectory) {
          row.classList.add('is-dir');
          row.setAttribute('aria-expanded', String(isExpanded));
        }
        if (node.ignored) row.classList.add('is-ignored');
        if (node.deleted) row.classList.add('is-deleted');
        if (node.status) row.dataset.status = node.status;
        if (node.bubbleStatus) row.dataset.bubble = node.bubbleStatus;
        if (state.selectedNode && state.selectedNode.relPath === node.relPath) {
          row.classList.add('selected');
        }

        const tooltipParts = [node.relPath];
        if (node.statusDetail) tooltipParts.push(node.statusDetail);
        if (node.ignored) tooltipParts.push('Ignored');
        row.title = tooltipParts.join(' — ');

        for (let i = 0; i < depth; i += 1) {
          const indent = document.createElement('span');
          indent.className = 'tree-indent';
          indent.style.width = '15px';
          const guide = document.createElement('span');
          guide.className = 'tree-indent-guide';
          guide.style.left = '7px';
          indent.appendChild(guide);
          row.appendChild(indent);
        }

        const leadPad = document.createElement('span');
        leadPad.style.width = '7px';
        leadPad.style.flex = '0 0 7px';
        row.appendChild(leadPad);

        const chevron = document.createElement('span');
        chevron.className = 'tree-chevron';
        if (node.isDirectory) {
          if (isExpanded) chevron.classList.add('expanded');
          chevron.appendChild(createChevronIcon());
        } else {
          chevron.classList.add('spacer');
        }
        row.appendChild(chevron);

        const iconWrap = document.createElement('span');
        iconWrap.className = 'tree-node-icon';
        iconWrap.appendChild(createNodeIcon(node, isExpanded));
        row.appendChild(iconWrap);

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = node.name;
        row.appendChild(label);

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'row-copy-btn';
        copyBtn.textContent = '@';
        copyBtn.title = `Copy ${escapeChatMention(node.relPath)}`;
        copyBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const mention = escapeChatMention(node.relPath);
          if (await copyText(mention)) {
            showToast(`Copied ${mention}`);
          }
        });
        row.appendChild(copyBtn);

        if (node.isDirectory) {
          if (node.changedCount > 0) {
            const countEl = document.createElement('span');
            countEl.className = 'dir-count';
            countEl.textContent = String(node.changedCount);
            row.appendChild(countEl);

            if (node.bubbleStatus) {
              const dot = document.createElement('span');
              dot.className = 'dir-dot';
              dot.dataset.status = node.bubbleStatus;
              row.appendChild(dot);
            }
          }
        } else if (node.status && node.status !== 'ignored') {
          const badge = document.createElement('span');
          badge.className = 'status-badge';
          badge.dataset.status = node.status;
          badge.textContent = node.status;
          row.appendChild(badge);
        }

        row.addEventListener('click', () => onNodeClick(node));
        fragment.appendChild(row);

        if (node.isDirectory && isExpanded && node.children && node.children.length > 0) {
          renderBranch(node.children, depth + 1);
        }
      }
    }

    renderBranch(children, 0);
    container.appendChild(fragment);
  }

  function collectDirPaths(node, out = []) {
    if (!node || !node.isDirectory) return out;
    if (node.relPath) out.push(node.relPath);
    for (const c of node.children || []) {
      collectDirPaths(c, out);
    }
    return out;
  }

  function onNodeClick(node) {
    if (node.isDirectory) {
      if (isFilterActive()) {
        if (state.filterCollapsed.has(node.relPath)) {
          state.filterCollapsed.delete(node.relPath);
        } else {
          state.filterCollapsed.add(node.relPath);
        }
      } else {
        const expanded = getExpandedSet();
        if (expanded.has(node.relPath)) {
          expanded.delete(node.relPath);
        } else {
          expanded.add(node.relPath);
        }
      }
      renderTree();
      return;
    }

    const isChanged = Boolean(node.status && node.status !== 'ignored');
    state.selectedNode = node;
    state.detailMode = isChanged ? 'diff' : 'preview';
    renderTree();
    void loadDetail();
  }

  // ---------------------------------------------------------------------------
  // Detail Pane (Preview & Diff)
  // ---------------------------------------------------------------------------
  function applySplitLayout() {
    const detailPane = $('detail-pane');
    const splitter = $('splitter');
    const treePane = $('tree-pane');
    const maxBtn = $('maximize-btn');

    if (!state.selectedNode) {
      detailPane.hidden = true;
      splitter.hidden = true;
      treePane.classList.remove('hidden-maximized');
      treePane.style.flex = '1 1 100%';
      maxBtn.classList.remove('active');
      return;
    }

    detailPane.hidden = false;
    maxBtn.classList.toggle('active', Boolean(state.detailMaximized));
    if (state.detailMaximized) {
      splitter.hidden = true;
      treePane.classList.add('hidden-maximized');
      detailPane.classList.add('maximized');
    } else {
      splitter.hidden = false;
      treePane.classList.remove('hidden-maximized');
      detailPane.classList.remove('maximized');
      const clamped = Math.min(0.8, Math.max(0.2, state.splitRatio));
      treePane.style.flex = `0 0 ${Math.round(clamped * 100)}%`;
      detailPane.style.flex = '1 1 0%';
    }
  }

  function renderDetailHeader() {
    const node = state.selectedNode;
    if (!node) return;

    const badge = $('detail-badge');
    const pathEl = $('detail-path');
    const statsEl = $('detail-diff-stats');
    const modeSwitch = $('mode-switch');

    pathEl.textContent = '';
    const lastSlash = node.relPath.lastIndexOf('/');
    if (lastSlash !== -1) {
      const dirSpan = document.createElement('span');
      dirSpan.className = 'detail-path-dir';
      dirSpan.textContent = node.relPath.slice(0, lastSlash + 1);
      const nameSpan = document.createElement('span');
      nameSpan.className = 'detail-path-name';
      nameSpan.textContent = node.relPath.slice(lastSlash + 1);
      pathEl.appendChild(dirSpan);
      pathEl.appendChild(nameSpan);
    } else {
      const nameSpan = document.createElement('span');
      nameSpan.className = 'detail-path-name';
      nameSpan.textContent = node.relPath;
      pathEl.appendChild(nameSpan);
    }
    pathEl.title = node.origPath ? `${node.relPath} (from ${node.origPath})` : node.relPath;

    const isChanged = Boolean(node.status && node.status !== 'ignored');
    if (isChanged) {
      badge.hidden = false;
      badge.dataset.status = node.status;
      badge.textContent = node.status;
      modeSwitch.hidden = false;
      $('mode-diff-btn').classList.toggle('active', state.detailMode === 'diff');
      $('mode-preview-btn').classList.toggle('active', state.detailMode === 'preview');
    } else {
      badge.hidden = true;
      modeSwitch.hidden = true;
    }

    const d = state.detailData;
    if (state.detailMode === 'diff' && d && d.kind === 'diff') {
      statsEl.textContent = '';
      const addSpan = document.createElement('span');
      addSpan.className = 'diff-stat-add';
      addSpan.textContent = `+${d.additions || 0}`;
      const delSpan = document.createElement('span');
      delSpan.className = 'diff-stat-del';
      delSpan.textContent = `-${d.deletions || 0}`;
      statsEl.appendChild(addSpan);
      statsEl.appendChild(delSpan);
      statsEl.hidden = false;
    } else {
      statsEl.hidden = true;
    }
  }

  function renderDetailBody(data) {
    const body = $('detail-body');
    body.textContent = '';
    body.classList.toggle('wrap', state.wrapLines);

    if (!data) {
      const div = document.createElement('div');
      div.className = 'detail-notice';
      div.textContent = 'Loading...';
      body.appendChild(div);
      return;
    }

    if (data.error) {
      const div = document.createElement('div');
      div.className = 'detail-notice';
      div.textContent = data.error;
      body.appendChild(div);
      return;
    }

    if (data.truncated) {
      const bar = document.createElement('div');
      bar.className = 'detail-trunc-bar';
      bar.textContent = 'Output truncated at 512 KB for responsive viewing.';
      body.appendChild(bar);
    }

    if (data.kind === 'image') {
      const wrap = document.createElement('div');
      wrap.className = 'image-preview-wrap';
      const box = document.createElement('div');
      box.className = 'image-preview-box';
      const img = document.createElement('img');
      img.src = data.dataUrl;
      img.alt = data.relPath || '';
      box.appendChild(img);
      const meta = document.createElement('div');
      meta.className = 'image-meta';
      img.addEventListener('load', () => {
        meta.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · ${(data.size / 1024).toFixed(1)} KB`;
      });
      meta.textContent = `${(data.size / 1024).toFixed(1)} KB`;
      wrap.appendChild(box);
      wrap.appendChild(meta);
      body.appendChild(wrap);
      return;
    }

    if (data.kind === 'binary' || data.kind === 'deleted' || data.kind === 'empty') {
      const div = document.createElement('div');
      div.className = 'detail-notice';
      div.textContent = data.message || 'No content to display.';
      body.appendChild(div);
      return;
    }

    if (data.kind === 'text') {
      const lines = (data.content || '').replace(/\r\n/g, '\n').split('\n');
      if (lines.length === 1 && lines[0] === '') {
        const div = document.createElement('div');
        div.className = 'detail-notice';
        div.textContent = '(Empty file)';
        body.appendChild(div);
        return;
      }

      const table = document.createElement('table');
      table.className = 'code-table';
      const tbody = document.createElement('tbody');
      for (let i = 0; i < lines.length; i += 1) {
        const tr = document.createElement('tr');
        const tdNum = document.createElement('td');
        tdNum.className = 'code-line-num';
        tdNum.textContent = String(i + 1);
        const tdTxt = document.createElement('td');
        tdTxt.className = 'code-line-text';
        tdTxt.textContent = lines[i] === '' ? ' ' : lines[i];
        tr.appendChild(tdNum);
        tr.appendChild(tdTxt);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
      return;
    }

    if (data.kind === 'diff') {
      if (!data.hunks || data.hunks.length === 0) {
        const div = document.createElement('div');
        div.className = 'detail-notice';
        div.textContent = 'No textual diff.';
        body.appendChild(div);
        return;
      }

      const table = document.createElement('table');
      table.className = 'diff-table';
      const tbody = document.createElement('tbody');

      for (const hunk of data.hunks) {
        const hunkTr = document.createElement('tr');
        hunkTr.className = 'diff-row-hunk';
        const hunkTd = document.createElement('td');
        hunkTd.colSpan = 4;
        hunkTd.className = 'diff-hunk-cell';
        hunkTd.textContent = hunk.header;
        hunkTr.appendChild(hunkTd);
        tbody.appendChild(hunkTr);

        for (const line of hunk.lines) {
          const tr = document.createElement('tr');
          if (line.type === 'add') tr.className = 'diff-row-add';
          else if (line.type === 'del') tr.className = 'diff-row-del';
          else if (line.type === 'meta') tr.className = 'diff-row-meta';

          const tdOld = document.createElement('td');
          tdOld.className = 'diff-gutter';
          tdOld.textContent = line.oldLine !== null && line.oldLine !== undefined ? String(line.oldLine) : '';

          const tdNew = document.createElement('td');
          tdNew.className = 'diff-gutter';
          tdNew.textContent = line.newLine !== null && line.newLine !== undefined ? String(line.newLine) : '';

          const tdSign = document.createElement('td');
          tdSign.className = 'diff-sign';
          tdSign.textContent = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';

          const tdText = document.createElement('td');
          tdText.className = 'diff-text';
          tdText.textContent = line.text === '' ? ' ' : line.text;

          tr.appendChild(tdOld);
          tr.appendChild(tdNew);
          tr.appendChild(tdSign);
          tr.appendChild(tdText);
          tbody.appendChild(tr);
        }
      }

      table.appendChild(tbody);
      body.appendChild(table);
    }
  }

  async function loadDetail() {
    const node = state.selectedNode;
    applySplitLayout();
    if (!node || !state.activeRoot) return;

    state.detailData = null;
    renderDetailHeader();
    renderDetailBody(null);

    try {
      let result;
      if (state.detailMode === 'diff') {
        result = await apiPost('/api/file/diff', {
          root: state.activeRoot,
          relPath: node.relPath,
          isGitRepo: Boolean(state.treeData?.isGitRepo),
          status: node.status || 'M',
          origPath: node.origPath || null,
        });
      } else {
        result = await apiPost('/api/file/preview', {
          root: state.activeRoot,
          relPath: node.relPath,
        });
      }
      if (state.selectedNode?.relPath !== node.relPath) return;
      state.detailData = result;
      renderDetailHeader();
      renderDetailBody(result);
    } catch (err) {
      if (state.selectedNode?.relPath !== node.relPath) return;
      const errObj = { error: err?.message || 'Failed to load file.' };
      state.detailData = errObj;
      renderDetailHeader();
      renderDetailBody(errObj);
    }
  }

  // ---------------------------------------------------------------------------
  // Workspace Sync & Tree Loading
  // ---------------------------------------------------------------------------
  function findNodeByRelPath(node, targetRel) {
    if (!node) return null;
    if (!node.isDirectory && node.relPath === targetRel) return node;
    for (const c of node.children || []) {
      const found = findNodeByRelPath(c, targetRel);
      if (found) return found;
    }
    return null;
  }

  async function refreshTree({ reloadOpenDetail = false } = {}) {
    if (!state.activeRoot) {
      state.treeData = null;
      renderTree();
      return;
    }
    state.loadingTree = true;
    if (!state.treeData) renderTree();

    try {
      const res = await apiPost('/api/tree', {
        root: state.activeRoot,
        showIgnored: state.showIgnored,
      });
      state.treeData = res;
      state.version = res.version || state.version;
      state.loadingTree = false;

      if (state.selectedNode) {
        const updatedNode = findNodeByRelPath(res.tree, state.selectedNode.relPath);
        if (updatedNode) {
          state.selectedNode = updatedNode;
        }
        if (reloadOpenDetail) {
          void loadDetail();
        }
      }
      renderTree();
    } catch (err) {
      state.loadingTree = false;
      showToast(err?.message || 'Failed to scan workspace');
      renderTree();
    }
  }

  async function applyWorkspaceUris(uris) {
    const cleanUris = Array.isArray(uris) ? uris.filter(Boolean) : [];
    if (cleanUris.length === 0) {
      state.roots = [];
      state.activeRoot = null;
      state.treeData = null;
      state.selectedNode = null;
      applySplitLayout();
      renderTree();
      return;
    }

    try {
      const reg = await apiPost('/api/workspace/register', { workspaceUris: cleanUris });
      state.roots = reg.roots || [];
      const stillValid = state.roots.some((r) => r.path === state.activeRoot);
      if (!stillValid) {
        state.activeRoot = state.roots[0]?.path || null;
        state.selectedNode = null;
        state.detailData = null;
        state.treeData = null;
        applySplitLayout();
      }
      if (state.activeRoot && reg.versions) {
        state.version = reg.versions[state.activeRoot] || 0;
      }
      await refreshTree({ reloadOpenDetail: Boolean(state.selectedNode) });
    } catch (err) {
      showToast(err?.message || 'Failed to register workspace');
    }
  }

  async function initWorkspaces() {
    const sidecar = window.sidecar;
    let resolvedInitial = false;

    if (sidecar && typeof sidecar.onWorkspaceChange === 'function') {
      sidecar.onWorkspaceChange((uris) => {
        if (Array.isArray(uris) && uris.length > 0) {
          resolvedInitial = true;
        }
        void applyWorkspaceUris(uris);
      });
    }

    if (sidecar && typeof sidecar.getWorkspaceUris === 'function') {
      try {
        const uris = await Promise.race([
          sidecar.getWorkspaceUris(),
          new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        if (Array.isArray(uris) && uris.length > 0) {
          resolvedInitial = true;
          await applyWorkspaceUris(uris);
          return;
        }
      } catch {}
    }

    if (!resolvedInitial && sidecar?.conversationId && sidecar.agent?.getConversationMetadata) {
      try {
        const metaRes = await sidecar.agent.getConversationMetadata(sidecar.conversationId);
        const meta = metaRes?.response?.conversationMetadata?.metadata ||
          metaRes?.response?.conversation_metadata?.metadata;
        const fallbackUris = [];
        if (Array.isArray(meta?.workspaces)) {
          for (const w of meta.workspaces) {
            if (w?.workspaceFolderAbsoluteUri) fallbackUris.push(w.workspaceFolderAbsoluteUri);
          }
        }
        if (fallbackUris.length === 0 && Array.isArray(meta?.workspaceUris)) {
          fallbackUris.push(...meta.workspaceUris);
        }
        if (fallbackUris.length > 0) {
          await applyWorkspaceUris(fallbackUris);
          return;
        }
      } catch {}
    }

    renderTree();
  }

  // ---------------------------------------------------------------------------
  // Visibility-gated lightweight version watcher
  // ---------------------------------------------------------------------------
  async function checkVersionAndRefresh() {
    if (!state.activeRoot || state.checkingVersion || document.visibilityState !== 'visible') {
      return;
    }
    state.checkingVersion = true;
    try {
      const res = await apiPost('/api/watch-version', { root: state.activeRoot });
      if (typeof res?.version === 'number' && res.version !== state.version) {
        state.version = res.version;
        await refreshTree({ reloadOpenDetail: Boolean(state.selectedNode) });
      }
    } catch {
      // Ignore transient errors during polling
    } finally {
      state.checkingVersion = false;
    }
  }

  function syncPollingState() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    if (document.visibilityState === 'visible') {
      state.pollTimer = setInterval(() => {
        void checkVersionAndRefresh();
      }, 2500);
    }
  }

  document.addEventListener('visibilitychange', () => {
    syncPollingState();
    if (document.visibilityState === 'visible') {
      void checkVersionAndRefresh();
    }
  });
  window.addEventListener('focus', () => {
    void checkVersionAndRefresh();
  });

  // ---------------------------------------------------------------------------
  // UI Event Bindings
  // ---------------------------------------------------------------------------
  $('ws-select').addEventListener('change', (e) => {
    state.activeRoot = e.target.value || null;
    state.selectedNode = null;
    state.detailData = null;
    state.treeData = null;
    applySplitLayout();
    void refreshTree();
  });

  $('refresh-btn').addEventListener('click', () => {
    void refreshTree({ reloadOpenDetail: Boolean(state.selectedNode) });
  });

  $('stats-pill-btn').addEventListener('click', () => {
    state.changesOnly = !state.changesOnly;
    state.filterCollapsed.clear();
    writePref(STORAGE_KEYS.changesOnly, state.changesOnly ? '1' : '0');
    renderTree();
  });

  $('changes-only-btn').addEventListener('click', () => {
    state.changesOnly = !state.changesOnly;
    state.filterCollapsed.clear();
    writePref(STORAGE_KEYS.changesOnly, state.changesOnly ? '1' : '0');
    renderTree();
  });

  $('ignored-btn').addEventListener('click', () => {
    state.showIgnored = !state.showIgnored;
    writePref(STORAGE_KEYS.showIgnored, state.showIgnored ? '1' : '0');
    void refreshTree();
  });

  $('filter-input').addEventListener('input', (e) => {
    state.filterText = e.target.value;
    state.filterCollapsed.clear();
    renderTree();
  });

  $('filter-clear-btn').addEventListener('click', () => {
    state.filterText = '';
    $('filter-input').value = '';
    state.filterCollapsed.clear();
    renderTree();
  });

  $('expand-all-btn').addEventListener('click', () => {
    if (!state.treeData?.tree) return;
    if (isFilterActive()) {
      state.filterCollapsed.clear();
    } else {
      const set = getExpandedSet();
      for (const p of collectDirPaths(state.treeData.tree)) {
        set.add(p);
      }
    }
    renderTree();
  });

  $('collapse-all-btn').addEventListener('click', () => {
    if (!state.treeData?.tree) return;
    if (isFilterActive()) {
      for (const p of collectDirPaths(state.treeData.tree)) {
        state.filterCollapsed.add(p);
      }
    } else {
      getExpandedSet().clear();
    }
    renderTree();
  });

  $('mode-diff-btn').addEventListener('click', () => {
    if (state.detailMode === 'diff') return;
    state.detailMode = 'diff';
    void loadDetail();
  });

  $('mode-preview-btn').addEventListener('click', () => {
    if (state.detailMode === 'preview') return;
    state.detailMode = 'preview';
    void loadDetail();
  });

  $('wrap-btn').addEventListener('click', () => {
    state.wrapLines = !state.wrapLines;
    writePref(STORAGE_KEYS.wrapLines, state.wrapLines ? '1' : '0');
    $('wrap-btn').classList.toggle('active', state.wrapLines);
    $('detail-body').classList.toggle('wrap', state.wrapLines);
  });

  $('copy-path-btn').addEventListener('click', async () => {
    if (!state.selectedNode) return;
    const mention = escapeChatMention(state.selectedNode.relPath);
    if (await copyText(mention)) {
      showToast(`Copied ${mention}`);
    }
  });

  $('maximize-btn').addEventListener('click', () => {
    state.detailMaximized = !state.detailMaximized;
    applySplitLayout();
  });

  $('close-detail-btn').addEventListener('click', () => {
    state.selectedNode = null;
    state.detailData = null;
    state.detailMaximized = false;
    applySplitLayout();
    renderTree();
  });

  // Draggable horizontal splitter
  (function initSplitter() {
    const splitter = $('splitter');
    const container = $('split-container');
    let dragging = false;

    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      splitter.classList.add('dragging');
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = (e.clientY - rect.top) / rect.height;
      state.splitRatio = Math.min(0.8, Math.max(0.2, ratio));
      applySplitLayout();
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      splitter.classList.remove('dragging');
      writePref(STORAGE_KEYS.splitRatio, String(state.splitRatio));
    });
  })();

  applySplitLayout();
  syncPollingState();
  void initWorkspaces();
})();
