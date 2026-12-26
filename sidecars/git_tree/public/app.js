(function () {
  const $ = (id) => document.getElementById(id);

  const STORAGE_KEYS = {
    changesOnly: 'agyGitTree.changesOnly',
    showIgnored: 'agyGitTree.showIgnored',
    wrapLines: 'agyGitTree.wrapLines',
    splitLayout: 'agyGitTree.splitLayout', // 'vertical' | 'horizontal'
    splitRatioV: 'agyGitTree.splitRatio',
    splitRatioH: 'agyGitTree.splitRatioH',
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

  function readStringPref(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      return val || fallback;
    } catch {
      return fallback;
    }
  }

  function readFloatPref(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = Number.parseFloat(raw || '');
      return Number.isFinite(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function writePref(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {}
  }

  const savedLayout = readStringPref(STORAGE_KEYS.splitLayout, 'vertical');

  const state = {
    roots: [],
    activeRoot: null,
    treeData: null,
    version: 0,
    filterText: '',
    changesOnly: readBoolPref(STORAGE_KEYS.changesOnly, false),
    showIgnored: readBoolPref(STORAGE_KEYS.showIgnored, false),
    wrapLines: readBoolPref(STORAGE_KEYS.wrapLines, false),
    splitLayout: savedLayout === 'horizontal' ? 'horizontal' : 'vertical',
    splitRatioV: readFloatPref(STORAGE_KEYS.splitRatioV, 0.52),
    splitRatioH: readFloatPref(STORAGE_KEYS.splitRatioH, 0.34), // right tree width share
    rootCollapsed: false,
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
  function parseOpaqueRgb(colorStr) {
    const raw = String(colorStr || '').trim();
    if (!raw || raw === 'transparent') return null;
    const m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(raw);
    if (!m) return null;
    if (m[4] !== undefined) {
      const alpha = m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number.parseFloat(m[4]);
      if (!Number.isFinite(alpha) || alpha <= 0.01) return null;
    }
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function syncThemeContrast(explicitScheme) {
    if (explicitScheme === 'light' || explicitScheme === 'dark') {
      document.documentElement.setAttribute('data-theme', explicitScheme);
      return;
    }
    requestAnimationFrame(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const rootBg = getComputedStyle(document.documentElement).backgroundColor;
      const rgb = parseOpaqueRgb(bodyBg) || parseOpaqueRgb(rootBg);
      if (!rgb) return;
      const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      document.documentElement.setAttribute('data-theme', luminance > 0.55 ? 'light' : 'dark');
    });
  }

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'theme-change') {
      syncThemeContrast(event.data.scheme);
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
  // Utilities & Native-style SVG Icon Set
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

  function createSvgEl(shapes, { viewBox = '0 0 16 16', width = 16, height = 16 } = {}) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const def of shapes) {
      const el = document.createElementNS(ns, def.tag || 'path');
      for (const [k, v] of Object.entries(def.attrs || {})) {
        el.setAttribute(k, String(v));
      }
      if (def.text !== undefined) {
        el.textContent = def.text;
      }
      svg.appendChild(el);
    }
    return svg;
  }

  function createBranchIcon() {
    return createSvgEl([
      { tag: 'circle', attrs: { cx: 4.5, cy: 4, r: 1.5, stroke: 'currentColor', 'stroke-width': 1.4 } },
      { tag: 'circle', attrs: { cx: 4.5, cy: 12, r: 1.5, stroke: 'currentColor', 'stroke-width': 1.4 } },
      { tag: 'circle', attrs: { cx: 11.5, cy: 6, r: 1.5, stroke: 'currentColor', 'stroke-width': 1.4 } },
      {
        tag: 'path',
        attrs: {
          d: 'M4.5 5.5v5M11.5 7.5c0 2.3-2.3 2.5-7 2.5',
          stroke: 'currentColor',
          'stroke-width': 1.4,
          'stroke-linecap': 'round',
        },
      },
    ], { width: 12, height: 12 });
  }

  function createSplitLayoutIcon(layout) {
    // Shows target/active split layout clearly (top-bottom vs left-right)
    if (layout === 'horizontal') {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2, y: 2.5, width: 12, height: 11, rx: 1.75, stroke: 'currentColor', 'stroke-width': 1.35 } },
        { tag: 'path', attrs: { d: 'M9.5 2.5v11', stroke: 'currentColor', 'stroke-width': 1.35 } },
        { tag: 'rect', attrs: { x: 10.2, y: 3.3, width: 3, height: 9.4, rx: 0.7, fill: 'currentColor', opacity: 0.24 } },
      ], { width: 14, height: 14 });
    }
    return createSvgEl([
      { tag: 'rect', attrs: { x: 2, y: 2.5, width: 12, height: 11, rx: 1.75, stroke: 'currentColor', 'stroke-width': 1.35 } },
      { tag: 'path', attrs: { d: 'M2 8h12', stroke: 'currentColor', 'stroke-width': 1.35 } },
      { tag: 'rect', attrs: { x: 2.8, y: 8.7, width: 10.4, height: 4, rx: 0.7, fill: 'currentColor', opacity: 0.24 } },
    ], { width: 14, height: 14 });
  }

  function createEmptyTreeIcon() {
    return createSvgEl([
      {
        tag: 'path',
        attrs: {
          d: 'M2 4.2A1.45 1.45 0 0 1 3.45 2.75h2.9c.38 0 .74.16 1 .44l.8.86c.15.16.36.25.58.25h3.82A1.45 1.45 0 0 1 14 5.75v6.55a1.45 1.45 0 0 1-1.45 1.45h-9.1A1.45 1.45 0 0 1 2 12.3V4.2Z',
          stroke: 'currentColor',
          'stroke-width': 1.25,
          'stroke-linejoin': 'round',
        },
      },
    ], { width: 26, height: 26 });
  }

  const FOLDER_BADGE_MAP = {
    '.git': 'git',
    tests: 'tests',
    test: 'tests',
    __tests__: 'tests',
    spec: 'tests',
    specs: 'tests',
    assets: 'assets',
    asset: 'assets',
    images: 'assets',
    image: 'assets',
    img: 'assets',
    media: 'assets',
    icons: 'assets',
    public: 'assets',
    static: 'assets',
    src: 'src',
    source: 'src',
    lib: 'src',
    app: 'src',
    packages: 'src',
    sidecars: 'src',
    docs: 'docs',
    doc: 'docs',
    _aux: 'docs',
    scripts: 'scripts',
    script: 'scripts',
    bin: 'scripts',
    tools: 'scripts',
    '.github': 'config',
    '.vscode': 'config',
    '.gemini': 'config',
    '.hakimem': 'config',
    config: 'config',
    configs: 'config',
  };

  function createFolderIcon(name, expanded) {
    const key = String(name || '').toLowerCase();
    const badge = FOLDER_BADGE_MAP[key] || null;
    const shapes = [];

    if (expanded) {
      shapes.push(
        {
          tag: 'path',
          attrs: {
            d: 'M1.85 4.25A1.25 1.25 0 0 1 3.1 3h2.85c.33 0 .64.14.87.38l.78.82c.14.15.34.23.54.23h4.76A1.2 1.2 0 0 1 14.1 5.63v.92H3.9a1.25 1.25 0 0 0-1.2.9L1.85 11.2V4.25Z',
            stroke: 'currentColor',
            'stroke-width': 1.22,
            'stroke-linejoin': 'round',
          },
        },
        {
          tag: 'path',
          attrs: {
            d: badge
              ? 'M8.5 13H2.85a.95.95 0 0 1-.92-1.18l1.02-4.25A1.2 1.2 0 0 1 4.1 6.65h10.05a.85.85 0 0 1 .82 1.07l-.45 1.7'
              : 'M2.85 13a.95.95 0 0 1-.92-1.18l1.02-4.25A1.2 1.2 0 0 1 4.1 6.65h10.05a.85.85 0 0 1 .82 1.07l-1.08 4.28a1.25 1.25 0 0 1-1.2.98H2.85Z',
            stroke: 'currentColor',
            'stroke-width': 1.22,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          },
        },
      );
    } else {
      shapes.push({
        tag: 'path',
        attrs: {
          d: badge
            ? 'M8.2 13.1H3.05A1.2 1.2 0 0 1 1.85 11.9V4.25A1.25 1.25 0 0 1 3.1 3h2.85c.33 0 .64.14.87.38l.78.82c.14.15.34.23.54.23h4.81a1.2 1.2 0 0 1 1.2 1.2v2.45'
            : 'M3.05 13.1A1.2 1.2 0 0 1 1.85 11.9V4.25A1.25 1.25 0 0 1 3.1 3h2.85c.33 0 .64.14.87.38l.78.82c.14.15.34.23.54.23h4.81a1.2 1.2 0 0 1 1.2 1.2v6.27a1.2 1.2 0 0 1-1.2 1.2H3.05Z',
          stroke: 'currentColor',
          'stroke-width': 1.22,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      });
    }

    if (badge === 'git') {
      shapes.push({ tag: 'circle', attrs: { cx: 12.2, cy: 11.6, r: 2.25, fill: '#ea6c6f' } });
    } else if (badge === 'tests') {
      shapes.push(
        { tag: 'path', attrs: { d: 'M9.8 10.2L8.4 11.7l1.4 1.5', stroke: '#e57b65', 'stroke-width': 1.25, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
        { tag: 'path', attrs: { d: 'M13.5 10.2l1.4 1.5-1.4 1.5', stroke: '#e57b65', 'stroke-width': 1.25, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
        { tag: 'path', attrs: { d: 'M12.2 9.8l-1.1 3.8', stroke: '#e57b65', 'stroke-width': 1.15, 'stroke-linecap': 'round' } },
      );
    } else if (badge === 'assets') {
      shapes.push(
        { tag: 'rect', attrs: { x: 9.2, y: 9.2, width: 2.3, height: 2.3, rx: 0.55, fill: '#57b885' } },
        { tag: 'rect', attrs: { x: 12.1, y: 9.2, width: 2.3, height: 2.3, rx: 0.55, fill: '#5aa2e8' } },
        { tag: 'rect', attrs: { x: 9.2, y: 12.1, width: 2.3, height: 2.3, rx: 0.55, fill: '#df78a8' } },
        { tag: 'rect', attrs: { x: 12.1, y: 12.1, width: 2.3, height: 2.3, rx: 0.55, fill: '#61c2d8' } },
      );
    } else if (badge === 'src') {
      shapes.push({ tag: 'path', attrs: { d: 'M11.9 9.5l2.3 2.15-2.3 2.15-2.3-2.15Z', fill: '#57b885', opacity: 0.9 } });
    } else if (badge === 'docs') {
      shapes.push(
        { tag: 'path', attrs: { d: 'M9.6 10.2h4.4M9.6 12.1h3.2M9.6 13.8h2.2', stroke: '#6aa4e3', 'stroke-width': 1.2, 'stroke-linecap': 'round' } },
      );
    } else if (badge === 'scripts') {
      shapes.push(
        { tag: 'path', attrs: { d: 'M9.3 10.2l1.65 1.45-1.65 1.45M11.8 13.1h2.5', stroke: '#dfb65a', 'stroke-width': 1.25, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      );
    } else if (badge === 'config') {
      shapes.push(
        { tag: 'circle', attrs: { cx: 12, cy: 11.7, r: 1.95, stroke: '#9b8de0', 'stroke-width': 1.25 } },
        { tag: 'circle', attrs: { cx: 12, cy: 11.7, r: 0.65, fill: '#9b8de0' } },
      );
    }

    return createSvgEl(shapes, { width: 16, height: 16 });
  }

  function createFileIcon(name) {
    const lower = String(name || '').toLowerCase();
    const dotIdx = lower.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : '';

    // Git config files (.gitignore, .gitattributes, .gitmodules)
    if (lower === '.gitignore' || lower === '.gitattributes' || lower === '.gitmodules') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M8 1.8l6.2 6.2L8 14.2 1.8 8 8 1.8Z', fill: '#e05d60' } },
        { tag: 'circle', attrs: { cx: 8, cy: 5.5, r: 1.05, fill: '#141a15' } },
        { tag: 'circle', attrs: { cx: 8, cy: 10.5, r: 1.05, fill: '#141a15' } },
        { tag: 'circle', attrs: { cx: 10.5, cy: 8, r: 1.05, fill: '#141a15' } },
        { tag: 'path', attrs: { d: 'M6.4 3.9L8 5.5v5M8 5.5l2.5 2.5', stroke: '#141a15', 'stroke-width': 1.15, 'stroke-linecap': 'round' } },
      ], { width: 16, height: 16 });
    }

    // Node package manifests (teal hexagon + JS, matching native screenshot)
    if (lower === 'package.json' || lower === 'package-lock.json' || lower === 'pnpm-lock.yaml' || lower === 'yarn.lock') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M8 1.75l5.3 3.05v6.4L8 14.25l-5.3-3.05V4.8L8 1.75Z', stroke: '#3bb89a', 'stroke-width': 1.3, 'stroke-linejoin': 'round', fill: 'rgba(59, 184, 154, 0.10)' } },
        { tag: 'text', attrs: { x: 8, y: 10.3, 'text-anchor': 'middle', fill: '#4bd1b0', 'font-size': 6.4, 'font-weight': 700, 'font-family': 'system-ui, sans-serif' }, text: 'JS' },
      ], { width: 16, height: 16 });
    }

    // JSON / JSONC (amber curly braces, matching native screenshot)
    if (ext === 'json' || ext === 'jsonc' || ext === 'json5') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M6 3.5c-1.15 0-1.5.55-1.5 1.55v1.5c0 .7-.45 1.15-1.1 1.45.65.3 1.1.75 1.1 1.45v1.5c0 1 .35 1.55 1.5 1.55', stroke: '#dfa33a', 'stroke-width': 1.45, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
        { tag: 'path', attrs: { d: 'M10 3.5c1.15 0 1.5.55 1.5 1.55v1.5c0 .7.45 1.15 1.1 1.45-.65.3-1.1.75-1.1 1.45v1.5c0 1-.35 1.55-1.5 1.55', stroke: '#dfa33a', 'stroke-width': 1.45, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // Markdown (soft blue M↓, matching native screenshot)
    if (ext === 'md' || ext === 'mdx' || ext === 'markdown') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M2.2 11.4V4.8l2.5 3.1 2.5-3.1v6.6', stroke: '#5596ee', 'stroke-width': 1.55, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
        { tag: 'path', attrs: { d: 'M11.6 4.8v6.2M9.6 9.1l2 2.1 2-2.1', stroke: '#5596ee', 'stroke-width': 1.55, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // JavaScript
    if (ext === 'js' || ext === 'mjs' || ext === 'cjs') {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2.2, y: 2.2, width: 11.6, height: 11.6, rx: 2.2, stroke: '#dfb84b', 'stroke-width': 1.25, fill: 'rgba(223, 184, 75, 0.10)' } },
        { tag: 'text', attrs: { x: 8, y: 10.6, 'text-anchor': 'middle', fill: '#e8c660', 'font-size': 6.6, 'font-weight': 700, 'font-family': 'system-ui, sans-serif' }, text: 'JS' },
      ], { width: 16, height: 16 });
    }

    // TypeScript
    if (ext === 'ts' || ext === 'mts' || ext === 'cts') {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2.2, y: 2.2, width: 11.6, height: 11.6, rx: 2.2, stroke: '#4d92e3', 'stroke-width': 1.25, fill: 'rgba(77, 146, 227, 0.11)' } },
        { tag: 'text', attrs: { x: 8, y: 10.6, 'text-anchor': 'middle', fill: '#67a9f2', 'font-size': 6.6, 'font-weight': 700, 'font-family': 'system-ui, sans-serif' }, text: 'TS' },
      ], { width: 16, height: 16 });
    }

    // JSX / TSX
    if (ext === 'jsx' || ext === 'tsx') {
      return createSvgEl([
        { tag: 'ellipse', attrs: { cx: 8, cy: 8, rx: 5.5, ry: 2.2, stroke: '#52bfd8', 'stroke-width': 1.15 } },
        { tag: 'ellipse', attrs: { cx: 8, cy: 8, rx: 5.5, ry: 2.2, stroke: '#52bfd8', 'stroke-width': 1.15, transform: 'rotate(60 8 8)' } },
        { tag: 'ellipse', attrs: { cx: 8, cy: 8, rx: 5.5, ry: 2.2, stroke: '#52bfd8', 'stroke-width': 1.15, transform: 'rotate(120 8 8)' } },
        { tag: 'circle', attrs: { cx: 8, cy: 8, r: 1.1, fill: '#52bfd8' } },
      ], { width: 16, height: 16 });
    }

    // HTML / XML / Vue / Svelte
    if (ext === 'html' || ext === 'htm' || ext === 'xml') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M5.6 4.4L2.2 8l3.4 3.6M10.4 4.4L13.8 8l-3.4 3.6M8.9 3.6l-1.8 8.8', stroke: '#e07b53', 'stroke-width': 1.35, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // CSS / SCSS / Less
    if (ext === 'css' || ext === 'scss' || ext === 'sass' || ext === 'less') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M6.2 3.2L4.9 12.8M11.1 3.2l-1.3 9.6M3.1 6.2h10.2M2.7 9.9h10.2', stroke: '#ad82e6', 'stroke-width': 1.35, 'stroke-linecap': 'round' } },
      ], { width: 16, height: 16 });
    }

    // Python
    if (ext === 'py' || ext === 'pyw' || ext === 'ipynb') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M7.9 2.5c-2.1 0-2.5.9-2.5 2v1.3h3.6v.6H4.2c-1.1 0-2 .8-2 2.2s.8 2.2 2 2.2h1V9.6c0-1 .8-1.8 1.9-1.8h2.6c.9 0 1.6-.7 1.6-1.6V4.5c0-1.1-.9-2-3.4-2Z', stroke: '#5998db', 'stroke-width': 1.2, 'stroke-linejoin': 'round' } },
        { tag: 'path', attrs: { d: 'M8.1 13.5c2.1 0 2.5-.9 2.5-2v-1.3H7v-.6h4.8c1.1 0 2-.8 2-2.2s-.8-2.2-2-2.2h-1v1.2c0 1-.8 1.8-1.9 1.8H6.3c-.9 0-1.6.7-1.6 1.6v1.7c0 1.1.9 2 3.4 2Z', stroke: '#dcb750', 'stroke-width': 1.2, 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // Shell / PowerShell / Batch
    if (ext === 'sh' || ext === 'bash' || ext === 'zsh' || ext === 'ps1' || ext === 'psm1' || ext === 'bat' || ext === 'cmd') {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2, y: 2.8, width: 12, height: 10.4, rx: 1.9, stroke: '#62bc8b', 'stroke-width': 1.25 } },
        { tag: 'path', attrs: { d: 'M4.7 6.2L7 8.1l-2.3 1.9M8.1 10.1h3.2', stroke: '#62bc8b', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // YAML / TOML / INI / ENV
    if (ext === 'yml' || ext === 'yaml' || ext === 'toml' || ext === 'ini' || ext === 'conf' || lower.startsWith('.env')) {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M3.2 4.5h9.6M3.2 8h9.6M3.2 11.5h9.6', stroke: '#9f88d6', 'stroke-width': 1.25, 'stroke-linecap': 'round' } },
        { tag: 'circle', attrs: { cx: 6, cy: 4.5, r: 1.2, fill: '#b39fe6' } },
        { tag: 'circle', attrs: { cx: 10.3, cy: 8, r: 1.2, fill: '#b39fe6' } },
        { tag: 'circle', attrs: { cx: 7.2, cy: 11.5, r: 1.2, fill: '#b39fe6' } },
      ], { width: 16, height: 16 });
    }

    // Images & SVG
    if (ext === 'svg' || ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif' || ext === 'ico' || ext === 'bmp') {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.8, stroke: '#da7ca8', 'stroke-width': 1.25 } },
        { tag: 'circle', attrs: { cx: 5.5, cy: 5.8, r: 1.05, fill: '#da7ca8' } },
        { tag: 'path', attrs: { d: 'M3.2 11.6l3.1-3.1 2.2 2 2.2-2.5 2.1 3.6', stroke: '#da7ca8', 'stroke-width': 1.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // CSV / TSV tables
    if (ext === 'csv' || ext === 'tsv') {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.7, stroke: '#55b884', 'stroke-width': 1.25 } },
        { tag: 'path', attrs: { d: 'M2.2 6.3h11.6M2.2 9.7h11.6M6.3 2.8v10.4M10 2.8v10.4', stroke: '#55b884', 'stroke-width': 1.1 } },
      ], { width: 16, height: 16 });
    }

    // Rust / Go / C / C++
    if (ext === 'rs' || ext === 'go' || ext === 'c' || ext === 'cpp' || ext === 'h' || ext === 'hpp' || ext === 'java') {
      const tint = ext === 'rs' ? '#d9845b' : ext === 'go' ? '#4ec2d6' : '#6b9be2';
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M5.8 4.4L2.4 8l3.4 3.6M10.2 4.4L13.6 8l-3.4 3.6', stroke: tint, 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // PDF
    if (ext === 'pdf') {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M3.4 2.2h6.2l3 3v8.6a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z', stroke: '#de6d6d', 'stroke-width': 1.25, 'stroke-linejoin': 'round' } },
        { tag: 'path', attrs: { d: 'M9.5 2.2v3.1h3.1M5.2 9.6h5.6M5.2 11.8h3.6', stroke: '#de6d6d', 'stroke-width': 1.2, 'stroke-linecap': 'round' } },
      ], { width: 16, height: 16 });
    }

    // LICENSE
    if (lower === 'license' || lower.startsWith('license.')) {
      return createSvgEl([
        { tag: 'path', attrs: { d: 'M8 2.1l4.8 1.9v3.6c0 3.1-2 5.3-4.8 6.4-2.8-1.1-4.8-3.3-4.8-6.4V4L8 2.1Z', stroke: '#d6ac56', 'stroke-width': 1.25, 'stroke-linejoin': 'round' } },
      ], { width: 16, height: 16 });
    }

    // Dockerfile
    if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) {
      return createSvgEl([
        { tag: 'rect', attrs: { x: 2.5, y: 7.4, width: 3.1, height: 2.7, rx: 0.4, stroke: '#58a4e3', 'stroke-width': 1.15 } },
        { tag: 'rect', attrs: { x: 6.4, y: 7.4, width: 3.1, height: 2.7, rx: 0.4, stroke: '#58a4e3', 'stroke-width': 1.15 } },
        { tag: 'rect', attrs: { x: 10.3, y: 7.4, width: 3.1, height: 2.7, rx: 0.4, stroke: '#58a4e3', 'stroke-width': 1.15 } },
        { tag: 'rect', attrs: { x: 6.4, y: 3.9, width: 3.1, height: 2.7, rx: 0.4, stroke: '#58a4e3', 'stroke-width': 1.15 } },
        { tag: 'path', attrs: { d: 'M2.2 12.1h11.6', stroke: '#58a4e3', 'stroke-width': 1.25, 'stroke-linecap': 'round' } },
      ], { width: 16, height: 16 });
    }

    // Default clean outline file
    return createSvgEl([
      {
        tag: 'path',
        attrs: {
          d: 'M3.6 2.2h5.8l3.1 3.1v8.2a1.1 1.1 0 0 1-1.1 1.1H3.6a1.1 1.1 0 0 1-1.1-1.1V3.3a1.1 1.1 0 0 1 1.1-1.1Z',
          stroke: '#7c9082',
          'stroke-width': 1.22,
          'stroke-linejoin': 'round',
        },
      },
      {
        tag: 'path',
        attrs: {
          d: 'M9.2 2.2v3.3h3.3',
          stroke: '#7c9082',
          'stroke-width': 1.22,
          'stroke-linejoin': 'round',
        },
      },
    ], { width: 16, height: 16 });
  }

  function createNodeIcon(node, expanded) {
    if (node.isDirectory) {
      return createFolderIcon(node.name, expanded);
    }
    return createFileIcon(node.name);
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

  function syncSplitLayoutButtons() {
    const isHorizontal = state.splitLayout === 'horizontal';
    const nextTitle = isHorizontal
      ? 'Side-by-side split (click for top-bottom)'
      : 'Top-bottom split (click for side-by-side)';

    for (const id of ['split-layout-btn', 'detail-split-btn']) {
      const btn = $(id);
      if (!btn) continue;
      btn.textContent = '';
      btn.appendChild(createSplitLayoutIcon(state.splitLayout));
      btn.title = nextTitle;
      btn.classList.toggle('active', isHorizontal);
    }
  }

  function renderHeader() {
    const wsToggleBtn = $('ws-toggle-btn');
    const wsSelectWrap = $('ws-select-wrap');
    const wsSelect = $('ws-select');

    if (state.roots.length > 1) {
      wsToggleBtn.hidden = true;
      wsSelectWrap.hidden = false;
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
      wsSelectWrap.hidden = true;
      wsToggleBtn.hidden = false;
      wsToggleBtn.classList.toggle('collapsed', state.rootCollapsed && !isFilterActive());
    }

    const branchBadge = $('branch-badge');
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
    } else {
      branchBadge.hidden = true;
    }

    const totalChanges = (data && data.isGitRepo && data.counts) ? (data.counts.total || 0) : 0;
    const changesCountEl = $('changes-count');
    if (totalChanges > 0) {
      changesCountEl.textContent = String(totalChanges);
      changesCountEl.hidden = false;
    } else {
      changesCountEl.hidden = true;
    }

    $('changes-only-btn').classList.toggle('active', state.changesOnly);
    $('ignored-btn').classList.toggle('active', state.showIgnored);
    $('wrap-btn').classList.toggle('active', state.wrapLines);
    $('refresh-btn').classList.toggle('spinning', state.loadingTree);
    $('filter-clear-btn').hidden = state.filterText.length === 0;
    syncSplitLayoutButtons();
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

    const rootInfo = state.roots.find((r) => r.path === state.activeRoot);
    const rootName = rootInfo?.name || state.treeData.tree?.name || 'Workspace';
    const queryLower = state.filterText.trim().toLowerCase();
    const filteredRoot = filterNode(state.treeData.tree, queryLower, state.changesOnly);
    const children = filteredRoot ? filteredRoot.children : [];

    const expandedSet = getExpandedSet();
    const forcedExpand = isFilterActive();
    const rootExpanded = forcedExpand ? true : !state.rootCollapsed;
    const fragment = document.createDocumentFragment();

    // Workspace root row (aligned with native Open File tree root)
    const rootRow = document.createElement('div');
    rootRow.className = 'tree-row is-dir is-root';
    if (rootExpanded) rootRow.classList.add('is-expanded');
    rootRow.setAttribute('role', 'treeitem');
    rootRow.setAttribute('aria-expanded', String(rootExpanded));
    rootRow.title = state.activeRoot || rootName;

    const rootIconWrap = document.createElement('span');
    rootIconWrap.className = 'tree-node-icon';
    rootIconWrap.appendChild(createFolderIcon('', false));
    rootRow.appendChild(rootIconWrap);

    const rootLabel = document.createElement('span');
    rootLabel.className = 'tree-label';
    rootLabel.textContent = rootName;
    rootRow.appendChild(rootLabel);

    const totalChanged = state.treeData.isGitRepo ? (state.treeData.counts?.total || 0) : 0;
    if (totalChanged > 0) {
      const meta = document.createElement('span');
      meta.className = 'dir-meta';
      const countEl = document.createElement('span');
      countEl.className = 'dir-count';
      countEl.textContent = String(totalChanged);
      meta.appendChild(countEl);
      rootRow.appendChild(meta);
    }

    rootRow.addEventListener('click', () => {
      if (!forcedExpand) {
        state.rootCollapsed = !state.rootCollapsed;
        renderTree();
      }
    });
    fragment.appendChild(rootRow);

    if (children.length === 0) {
      container.appendChild(fragment);
      container.appendChild(createEmptyNotice(
        state.changesOnly
          ? 'Working tree is clean — no uncommitted changes.'
          : 'No matching files.',
      ));
      return;
    }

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
          if (isExpanded) row.classList.add('is-expanded');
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
          if (i > 0) {
            const guide = document.createElement('span');
            guide.className = 'tree-indent-guide';
            indent.appendChild(guide);
          }
          row.appendChild(indent);
        }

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
            const meta = document.createElement('span');
            meta.className = 'dir-meta';
            const countEl = document.createElement('span');
            countEl.className = 'dir-count';
            countEl.textContent = String(node.changedCount);
            meta.appendChild(countEl);

            if (node.bubbleStatus) {
              const dot = document.createElement('span');
              dot.className = 'dir-dot';
              dot.dataset.status = node.bubbleStatus;
              meta.appendChild(dot);
            }
            row.appendChild(meta);
          }
        } else if (node.status && node.status !== 'ignored') {
          const badge = document.createElement('span');
          badge.className = 'status-letter';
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

    if (rootExpanded) {
      renderBranch(children, 1);
    }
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
  // Detail Pane & Manual Split Layout (Top-Bottom / Side-by-Side)
  // ---------------------------------------------------------------------------
  function applySplitLayout() {
    const container = $('split-container');
    const detailPane = $('detail-pane');
    const splitter = $('splitter');
    const treePane = $('tree-pane');
    const maxBtn = $('maximize-btn');

    const isHorizontal = state.splitLayout === 'horizontal';
    container.classList.toggle('layout-horizontal', isHorizontal);
    container.classList.toggle('layout-vertical', !isHorizontal);
    splitter.setAttribute('aria-orientation', isHorizontal ? 'vertical' : 'horizontal');
    syncSplitLayoutButtons();

    if (!state.selectedNode) {
      detailPane.hidden = true;
      splitter.hidden = true;
      treePane.classList.remove('hidden-maximized');
      treePane.style.flex = '1 1 100%';
      detailPane.style.flex = '';
      maxBtn.classList.remove('active');
      return;
    }

    detailPane.hidden = false;
    maxBtn.classList.toggle('active', Boolean(state.detailMaximized));

    if (state.detailMaximized) {
      splitter.hidden = true;
      treePane.classList.add('hidden-maximized');
      detailPane.classList.add('maximized');
      detailPane.style.flex = '1 1 100%';
    } else {
      splitter.hidden = false;
      treePane.classList.remove('hidden-maximized');
      detailPane.classList.remove('maximized');

      if (isHorizontal) {
        // Right side tree pane width share, left side detail pane gets the rest
        const clamped = Math.min(0.6, Math.max(0.2, state.splitRatioH));
        treePane.style.flex = `0 0 ${Math.round(clamped * 100)}%`;
        detailPane.style.flex = '1 1 0%';
      } else {
        const clamped = Math.min(0.8, Math.max(0.2, state.splitRatioV));
        treePane.style.flex = `0 0 ${Math.round(clamped * 100)}%`;
        detailPane.style.flex = '1 1 0%';
      }
    }
  }

  function toggleSplitLayout() {
    state.splitLayout = state.splitLayout === 'horizontal' ? 'vertical' : 'horizontal';
    writePref(STORAGE_KEYS.splitLayout, state.splitLayout);
    if (state.detailMaximized) {
      state.detailMaximized = false;
    }
    applySplitLayout();
    showToast(state.splitLayout === 'horizontal' ? 'Side-by-side split' : 'Top-bottom split');
  }

  function renderDetailHeader() {
    const node = state.selectedNode;
    if (!node) return;

    const iconEl = $('detail-file-icon');
    const badge = $('detail-badge');
    const pathEl = $('detail-path');
    const statsEl = $('detail-diff-stats');
    const modeSwitch = $('mode-switch');

    iconEl.textContent = '';
    iconEl.appendChild(createFileIcon(node.name));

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
    renderHeader();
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
  $('ws-toggle-btn').addEventListener('click', () => {
    if (isFilterActive()) return;
    state.rootCollapsed = !state.rootCollapsed;
    renderTree();
  });

  $('ws-select').addEventListener('change', (e) => {
    state.activeRoot = e.target.value || null;
    state.selectedNode = null;
    state.detailData = null;
    state.treeData = null;
    state.rootCollapsed = false;
    applySplitLayout();
    void refreshTree();
  });

  $('refresh-btn').addEventListener('click', () => {
    void refreshTree({ reloadOpenDetail: Boolean(state.selectedNode) });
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
    state.rootCollapsed = false;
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

  $('split-layout-btn').addEventListener('click', toggleSplitLayout);
  $('detail-split-btn').addEventListener('click', toggleSplitLayout);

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

  // Draggable splitter (handles both vertical top-bottom and horizontal side-by-side)
  (function initSplitter() {
    const splitter = $('splitter');
    const container = $('split-container');
    let dragging = false;

    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      splitter.classList.add('dragging');
      document.body.style.cursor = state.splitLayout === 'horizontal' ? 'col-resize' : 'row-resize';
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const rect = container.getBoundingClientRect();
      if (state.splitLayout === 'horizontal') {
        if (rect.width <= 0) return;
        // Tree sits on the right in horizontal mode
        const rightShare = (rect.right - e.clientX) / rect.width;
        state.splitRatioH = Math.min(0.6, Math.max(0.2, rightShare));
      } else {
        if (rect.height <= 0) return;
        const topShare = (e.clientY - rect.top) / rect.height;
        state.splitRatioV = Math.min(0.8, Math.max(0.2, topShare));
      }
      applySplitLayout();
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      splitter.classList.remove('dragging');
      document.body.style.cursor = '';
      if (state.splitLayout === 'horizontal') {
        writePref(STORAGE_KEYS.splitRatioH, String(state.splitRatioH));
      } else {
        writePref(STORAGE_KEYS.splitRatioV, String(state.splitRatioV));
      }
    });
  })();

  applySplitLayout();
  syncPollingState();
  void initWorkspaces();
})();
