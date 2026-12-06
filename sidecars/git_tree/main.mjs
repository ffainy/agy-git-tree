import { existsSync, readFileSync, watch } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { getFileDiff, getFilePreview } from './diff.mjs';
import { getWorkspaceTree } from './git.mjs';
import { createWorkspaceSecurity } from './security.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');
const WATCH_DEBOUNCE_MS = 350;
const HEALTH_POLL_MS = 30_000;
const HEALTH_MAX_FAILURES = 4;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

async function loadSidecarSdk() {
  try {
    return await import('sidecar_sdk');
  } catch {
    const fallback = join(
      homedir(),
      '.gemini',
      'antigravity',
      'lib',
      'node_modules',
      'sidecar_sdk',
      'index.mjs',
    );
    return import(pathToFileURL(fallback).href);
  }
}

function shouldIgnoreWatchEvent(filename) {
  if (!filename) return false;
  const norm = String(filename).replace(/\\/g, '/');
  if (norm === '.git' || norm.startsWith('.git/')) {
    if (norm.startsWith('.git/objects/') || norm === '.git/objects') return true;
    if (norm.startsWith('.git/logs/') || norm === '.git/logs') return true;
    if (norm.endsWith('.lock')) return true;
    // Keep .git/index, .git/HEAD, .git/refs/* so commits/checkouts refresh immediately.
    return !(
      norm === '.git/index' ||
      norm === '.git/HEAD' ||
      norm.startsWith('.git/refs/') ||
      norm === '.git/MERGE_HEAD'
    );
  }
  return false;
}

export function createWatcherManager({ debounceMs = WATCH_DEBOUNCE_MS } = {}) {
  /** @type {Map<string, { path: string, watcher: import('node:fs').FSWatcher | null, version: number, timer: NodeJS.Timeout | null }>} */
  const entries = new Map();

  function keyOf(p) {
    return process.platform === 'win32' ? p.toLowerCase() : p;
  }

  function ensureWatched(rootPath) {
    const key = keyOf(rootPath);
    const existing = entries.get(key);
    if (existing) return existing;

    const record = {
      path: rootPath,
      watcher: null,
      version: 1,
      timer: null,
    };

    try {
      const watcher = watch(rootPath, { recursive: true }, (_eventType, filename) => {
        if (shouldIgnoreWatchEvent(filename)) return;
        if (record.timer) clearTimeout(record.timer);
        record.timer = setTimeout(() => {
          record.timer = null;
          record.version += 1;
        }, debounceMs);
        record.timer.unref?.();
      });
      watcher.on('error', (err) => {
        console.warn(`[agy-git-tree] watcher error on ${rootPath}:`, err?.message || err);
      });
      record.watcher = watcher;
    } catch (err) {
      console.warn(`[agy-git-tree] failed to watch ${rootPath}:`, err?.message || err);
    }

    entries.set(key, record);
    return record;
  }

  function syncRoots(roots) {
    const activeKeys = new Set(roots.map((r) => keyOf(r.path)));
    for (const [key, rec] of entries.entries()) {
      if (!activeKeys.has(key)) {
        if (rec.timer) clearTimeout(rec.timer);
        try {
          rec.watcher?.close();
        } catch {}
        entries.delete(key);
      }
    }
    for (const r of roots) {
      ensureWatched(r.path);
    }
  }

  function getVersion(rootPath) {
    if (!rootPath) return 0;
    const rec = entries.get(keyOf(rootPath));
    return rec ? rec.version : 0;
  }

  function closeAll() {
    for (const rec of entries.values()) {
      if (rec.timer) clearTimeout(rec.timer);
      try {
        rec.watcher?.close();
      } catch {}
    }
    entries.clear();
  }

  return {
    ensureWatched,
    syncRoots,
    getVersion,
    closeAll,
  };
}

function parseLsAddress(raw) {
  const val = String(raw || '').trim();
  if (!val) return null;
  if (/^https?:\/\//i.test(val)) {
    try {
      const parsed = new URL(val);
      return {
        host: parsed.hostname || '127.0.0.1',
        port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
      };
    } catch {
      return null;
    }
  }
  const idx = val.lastIndexOf(':');
  if (idx <= 0) return null;
  const host = val.slice(0, idx).replace(/^\[|\]$/g, '');
  const port = Number.parseInt(val.slice(idx + 1), 10);
  if (!host || !Number.isInteger(port) || port <= 0) return null;
  return { host, port };
}

function checkHealthz(host, port) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        hostname: host,
        port,
        path: '/healthz',
        method: 'GET',
        timeout: 3000,
      },
      (res) => {
        res.resume();
        if ((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 500) {
          resolvePromise();
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function startSidecar({ enableWatchdog = true } = {}) {
  const { SidecarApp, Response } = await loadSidecarSdk();
  const app = new SidecarApp();
  const security = createWorkspaceSecurity();
  const watcherManager = createWatcherManager();

  const readPublicFile = (name) => readFileSync(join(PUBLIC_DIR, name), 'utf8');
  const jsonError = (err, fallbackStatus = 400) =>
    new Response(JSON.stringify({ error: err?.message || String(err) }), {
      contentType: 'application/json; charset=utf-8',
      status: err?.status || fallbackStatus,
    });

  app.page('/', () => new Response(readPublicFile('index.html'), {
    contentType: 'text/html; charset=utf-8',
    headers: NO_STORE_HEADERS,
  }));
  app.page('/styles.css', () => new Response(readPublicFile('styles.css'), {
    contentType: 'text/css; charset=utf-8',
    headers: NO_STORE_HEADERS,
  }));
  app.page('/app.js', () => new Response(readPublicFile('app.js'), {
    contentType: 'application/javascript; charset=utf-8',
    headers: NO_STORE_HEADERS,
  }));

  app.api('/api/workspace/register', (data) => {
    try {
      const uris = Array.isArray(data?.workspaceUris)
        ? data.workspaceUris
        : data?.root
          ? [data.root]
          : [];
      const reg = security.registerRoots(uris);
      watcherManager.syncRoots(reg.roots);
      const versions = {};
      for (const r of reg.roots) {
        versions[r.path] = watcherManager.getVersion(r.path);
      }
      return {
        roots: reg.roots,
        versions,
      };
    } catch (err) {
      return jsonError(err);
    }
  });

  app.api('/api/watch-version', (data) => {
    try {
      const root = security.getRegisteredRoot(data?.root);
      return {
        root: root.path,
        version: watcherManager.getVersion(root.path),
      };
    } catch (err) {
      return jsonError(err, 403);
    }
  });

  app.api('/api/tree', async (data) => {
    try {
      const root = security.getRegisteredRoot(data?.root);
      watcherManager.ensureWatched(root.path);
      const treeResult = await getWorkspaceTree(root.path, {
        showIgnored: Boolean(data?.showIgnored),
      });
      return {
        ...treeResult,
        version: watcherManager.getVersion(root.path),
      };
    } catch (err) {
      return jsonError(err, 403);
    }
  });

  app.api('/api/file/preview', (data) => {
    try {
      const target = security.assertWithinRoot(data?.root, data?.relPath, { allowMissing: true });
      return getFilePreview(target.root.path, target.relPath, target.absPath);
    } catch (err) {
      return jsonError(err, 403);
    }
  });

  app.api('/api/file/diff', async (data) => {
    try {
      const target = security.assertWithinRoot(data?.root, data?.relPath, { allowMissing: true });
      return await getFileDiff(target.root.path, target.relPath, target.absPath, {
        isGitRepo: data?.isGitRepo !== false,
        status: data?.status || 'M',
        origPath: data?.origPath || null,
      });
    } catch (err) {
      return jsonError(err, 403);
    }
  });

  const server = await app.run();

  let stopping = false;
  let watchdogTimer = null;
  let healthFailures = 0;

  const shutdown = async (reason) => {
    if (stopping) return;
    stopping = true;
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    watcherManager.closeAll();
    try {
      await app.close();
    } catch {}
    console.log(`[agy-git-tree] stopped (${reason})`);
  };

  if (enableWatchdog) {
    const ls = parseLsAddress(process.env.ANTIGRAVITY_LS_ADDRESS);
    if (ls) {
      watchdogTimer = setInterval(async () => {
        if (stopping) return;
        try {
          await checkHealthz(ls.host, ls.port);
          healthFailures = 0;
        } catch {
          healthFailures += 1;
          if (healthFailures >= HEALTH_MAX_FAILURES) {
            await shutdown('language server gone');
            process.exit(0);
          }
        }
      }, HEALTH_POLL_MS);
      watchdogTimer.unref?.();
    }
  }

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      void shutdown(sig).then(() => process.exit(0));
    });
  }

  return { app, server, shutdown, watcherManager, security };
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  existsSync(resolve(process.argv[1])) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startSidecar().catch((err) => {
    console.error('[agy-git-tree] fatal startup error:', err);
    process.exit(1);
  });
}
