import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';

/**
 * Convert a file:// URI or local filesystem path to a normalized local path.
 */
export function toLocalPath(uriOrPath) {
  if (!uriOrPath) return null;
  const raw = String(uriOrPath).trim();
  if (!raw) return null;
  if (/^file:\/\//i.test(raw)) {
    try {
      return resolve(fileURLToPath(raw));
    } catch {
      const stripped = decodeURIComponent(raw.replace(/^file:\/\/\/?/i, ''));
      return resolve(stripped);
    }
  }
  return resolve(raw);
}

function normKey(p) {
  return IS_WIN ? p.toLowerCase() : p;
}

function isWithinCanonical(parentReal, childReal) {
  const p = normKey(parentReal);
  const c = normKey(childReal);
  if (c === p) return true;
  const prefix = p.endsWith(sep) ? p : p + sep;
  return c.startsWith(prefix);
}

function createForbiddenError(message) {
  const err = new Error(message);
  err.status = 403;
  return err;
}

function findNearestExistingAncestor(targetPath) {
  let cursor = targetPath;
  while (cursor) {
    if (existsSync(cursor)) {
      return cursor;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

/**
 * Create a workspace root registry and path-traversal guard.
 */
export function createWorkspaceSecurity() {
  /** @type {Map<string, { path: string, realPath: string, name: string }>} */
  const rootsByReal = new Map();
  /** @type {Map<string, { path: string, realPath: string, name: string }>} */
  const rootsByPath = new Map();

  function registerRoots(urisOrPaths) {
    const list = Array.isArray(urisOrPaths) ? urisOrPaths : [];
    const nextReal = new Map();
    const nextPath = new Map();

    for (const item of list) {
      const local = toLocalPath(item);
      if (!local || !existsSync(local)) continue;
      let st;
      try {
        st = statSync(local);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      const realPath = realpathSync(local);
      const entry = {
        path: local,
        realPath,
        name: basename(local) || local,
      };
      nextReal.set(normKey(realPath), entry);
      nextPath.set(normKey(local), entry);
    }

    rootsByReal.clear();
    rootsByPath.clear();
    for (const [k, v] of nextReal.entries()) rootsByReal.set(k, v);
    for (const [k, v] of nextPath.entries()) rootsByPath.set(k, v);

    return { roots: Array.from(rootsByReal.values()) };
  }

  function getRegisteredRoot(rootPath) {
    const local = toLocalPath(rootPath);
    if (!local) {
      throw createForbiddenError('Workspace root is required.');
    }
    const byPath = rootsByPath.get(normKey(local));
    if (byPath) return byPath;

    if (existsSync(local)) {
      try {
        const real = realpathSync(local);
        const byReal = rootsByReal.get(normKey(real));
        if (byReal) return byReal;
      } catch {
        // Fall through to 403
      }
    }
    throw createForbiddenError(`Workspace root is not registered: ${local}`);
  }

  function listRoots() {
    return Array.from(rootsByReal.values());
  }

  /**
   * Verify `relOrAbsPath` stays strictly inside the registered `rootPath`.
   */
  function assertWithinRoot(rootPath, relOrAbsPath, { allowMissing = false } = {}) {
    const root = getRegisteredRoot(rootPath);
    if (typeof relOrAbsPath !== 'string' || !relOrAbsPath.trim() || relOrAbsPath.includes('\0')) {
      throw createForbiddenError('Invalid file path.');
    }

    const trimmed = relOrAbsPath.trim();
    const resolvedTarget = isAbsolute(trimmed) ? resolve(trimmed) : resolve(root.path, trimmed);
    const relFromRoot = relative(root.path, resolvedTarget);
    if (relFromRoot === '..' || relFromRoot.startsWith(`..${sep}`) || isAbsolute(relFromRoot)) {
      throw createForbiddenError(`Path escapes workspace root: ${trimmed}`);
    }

    if (existsSync(resolvedTarget)) {
      const targetReal = realpathSync(resolvedTarget);
      if (!isWithinCanonical(root.realPath, targetReal)) {
        throw createForbiddenError(`Resolved path escapes workspace root: ${trimmed}`);
      }
      return {
        root,
        absPath: resolvedTarget,
        realPath: targetReal,
        relPath: relFromRoot.split(sep).join('/'),
        exists: true,
      };
    }

    if (!allowMissing) {
      throw createForbiddenError(`Target path does not exist: ${trimmed}`);
    }

    const ancestor = findNearestExistingAncestor(resolvedTarget);
    if (!ancestor) {
      throw createForbiddenError(`No existing ancestor within workspace root: ${trimmed}`);
    }
    const ancestorReal = realpathSync(ancestor);
    if (!isWithinCanonical(root.realPath, ancestorReal)) {
      throw createForbiddenError(`Ancestor escapes workspace root: ${trimmed}`);
    }

    return {
      root,
      absPath: resolvedTarget,
      realPath: null,
      relPath: relFromRoot.split(sep).join('/'),
      exists: false,
    };
  }

  return {
    registerRoots,
    getRegisteredRoot,
    listRoots,
    assertWithinRoot,
  };
}
