import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

const STATUS_PRIORITY = {
  C: 6,
  D: 5,
  M: 4,
  R: 3,
  A: 2,
  U: 1,
};

const NON_GIT_NOISE_DIRS = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.turbo',
  'dist',
  'build',
  'target',
]);

function runGit(args, cwd) {
  return execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    encoding: 'utf8',
  });
}

function parseBranchHeader(headerLine) {
  const text = headerLine.slice(3).trim();
  const info = {
    branch: '',
    upstream: null,
    ahead: 0,
    behind: 0,
    detached: false,
    initial: false,
  };

  if (!text) return info;

  const initialMatch = /^(?:No commits yet on|Initial commit on)\s+(.+)$/i.exec(text);
  if (initialMatch) {
    info.branch = initialMatch[1].trim();
    info.initial = true;
    return info;
  }

  if (text.startsWith('HEAD (no branch)')) {
    info.branch = 'HEAD (detached)';
    info.detached = true;
    return info;
  }

  let mainPart = text;
  const bracketMatch = /\s+\[([^\]]+)\]$/.exec(text);
  if (bracketMatch) {
    mainPart = text.slice(0, bracketMatch.index);
    const stats = bracketMatch[1];
    const aheadMatch = /ahead\s+(\d+)/.exec(stats);
    const behindMatch = /behind\s+(\d+)/.exec(stats);
    if (aheadMatch) info.ahead = Number.parseInt(aheadMatch[1], 10);
    if (behindMatch) info.behind = Number.parseInt(behindMatch[1], 10);
    if (/\bgone\b/i.test(stats)) {
      info.upstreamGone = true;
    }
  }

  const dotsIdx = mainPart.indexOf('...');
  if (dotsIdx !== -1) {
    info.branch = mainPart.slice(0, dotsIdx).trim();
    info.upstream = mainPart.slice(dotsIdx + 3).trim() || null;
  } else {
    info.branch = mainPart.trim();
  }
  return info;
}

function classifyXY(x, y, origPath) {
  const xy = `${x}${y}`;
  if (x === '!' && y === '!') {
    return { status: 'ignored', statusDetail: 'Ignored (.gitignore)' };
  }
  if (x === '?' && y === '?') {
    return { status: 'U', statusDetail: 'Untracked' };
  }
  if (
    xy === 'UU' ||
    xy === 'AA' ||
    xy === 'DD' ||
    xy === 'AU' ||
    xy === 'UA' ||
    xy === 'DU' ||
    xy === 'UD'
  ) {
    return { status: 'C', statusDetail: `Merge conflict (${xy})` };
  }
  if (x === 'D' || y === 'D') {
    const scope = x === 'D' && y === ' ' ? 'staged' : y === 'D' && x === ' ' ? 'unstaged' : xy;
    return { status: 'D', statusDetail: `Deleted (${scope})` };
  }
  if (x === 'R' || y === 'R') {
    return {
      status: 'R',
      statusDetail: origPath ? `Renamed from ${origPath}` : 'Renamed',
    };
  }
  if (x === 'C' || y === 'C') {
    return {
      status: 'A',
      statusDetail: origPath ? `Copied from ${origPath}` : 'Copied',
    };
  }
  if (x === 'A') {
    return {
      status: 'A',
      statusDetail: y === 'M' ? 'Added (staged + modified)' : 'Added (staged)',
    };
  }
  if (x === 'M' || y === 'M') {
    const scope = x === 'M' && y === 'M' ? 'staged + unstaged' : x === 'M' ? 'staged' : 'unstaged';
    return { status: 'M', statusDetail: `Modified (${scope})` };
  }
  return { status: 'M', statusDetail: `Changed (${xy.trim() || xy})` };
}

/**
 * Parse output of `git -c core.quotepath=false status --porcelain=v1 -b -uall -z --ignored=matching`.
 */
export function parsePorcelainZ(rawStdout) {
  const raw = String(rawStdout || '');
  const tokens = raw.split('\0');
  let branch = {
    branch: '',
    upstream: null,
    ahead: 0,
    behind: 0,
    detached: false,
    initial: false,
  };
  const entries = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const rec = tokens[i];
    if (!rec) continue;

    if (rec.startsWith('## ')) {
      branch = parseBranchHeader(rec);
      continue;
    }

    if (rec.length < 4 || rec[2] !== ' ') {
      continue;
    }

    const x = rec[0];
    const y = rec[1];
    const path = rec.slice(3);
    let origPath = null;

    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      if (i + 1 < tokens.length && tokens[i + 1]) {
        origPath = tokens[i + 1];
        i += 1;
      }
    }

    const { status, statusDetail } = classifyXY(x, y, origPath);
    entries.push({
      xy: `${x}${y}`,
      x,
      y,
      path,
      origPath,
      status,
      statusDetail,
    });
  }

  return { branch, entries };
}

function mapRepoPathToWorkspace(gitPath, repoPrefix) {
  const clean = String(gitPath || '').replace(/\\/g, '/');
  if (!repoPrefix) return clean;
  const prefixWithSlash = `${repoPrefix}/`;
  if (IS_WIN) {
    if (clean.toLowerCase().startsWith(prefixWithSlash.toLowerCase())) {
      return clean.slice(prefixWithSlash.length);
    }
    return null;
  }
  if (clean.startsWith(prefixWithSlash)) {
    return clean.slice(prefixWithSlash.length);
  }
  return null;
}

function createDirNode(name, relPath, extras = {}) {
  return {
    name,
    relPath,
    isDirectory: true,
    children: [],
    ignored: Boolean(extras.ignored),
    virtual: Boolean(extras.virtual),
    truncated: Boolean(extras.truncated),
    bubbleStatus: null,
    changedCount: 0,
  };
}

function createFileNode(name, relPath, extras = {}) {
  return {
    name,
    relPath,
    isDirectory: false,
    status: extras.status || null,
    xy: extras.xy || null,
    statusDetail: extras.statusDetail || null,
    origPath: extras.origPath || null,
    ignored: Boolean(extras.ignored),
    deleted: Boolean(extras.deleted),
  };
}

function promoteStatus(current, candidate) {
  if (!candidate) return current;
  if (!current) return candidate;
  return (STATUS_PRIORITY[candidate] || 0) > (STATUS_PRIORITY[current] || 0) ? candidate : current;
}

function bubbleAndSortTree(node) {
  if (!node.isDirectory) {
    return {
      status: node.status,
      count: node.status && node.status !== 'ignored' ? 1 : 0,
    };
  }

  let bubble = null;
  let changedCount = 0;

  for (const child of node.children) {
    const res = bubbleAndSortTree(child);
    bubble = promoteStatus(bubble, res.status);
    changedCount += res.count;
  }

  node.bubbleStatus = bubble;
  node.changedCount = changedCount;

  node.children.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return { status: bubble, count: changedCount };
}

/**
 * Build the workspace directory tree merged with read-only Git status.
 */
export async function getWorkspaceTree(
  workspaceRoot,
  { showIgnored = false, maxEntries = 15000 } = {},
) {
  const rootName = basename(workspaceRoot) || workspaceRoot;
  let isGitRepo = false;
  let repoRoot = null;
  let repoPrefix = '';
  let branch = null;
  let parsedEntries = [];

  try {
    const { stdout: topOut } = await runGit(['rev-parse', '--show-toplevel', '--show-prefix'], workspaceRoot);
    const lines = topOut.replace(/\r\n/g, '\n').split('\n');
    const detectedTop = (lines[0] || '').trim();
    const detectedPrefix = (lines[1] || '').trim().replace(/\/+$/, '');
    if (detectedTop && existsSync(detectedTop)) {
      isGitRepo = true;
      repoRoot = detectedTop;
      repoPrefix = detectedPrefix;
    }
  } catch {
    isGitRepo = false;
  }

  if (isGitRepo && repoRoot) {
    const { stdout: statusOut } = await runGit(
      ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-b', '-uall', '-z', '--ignored=matching', '--', '.'],
      workspaceRoot,
    );
    const parsed = parsePorcelainZ(statusOut);
    branch = parsed.branch;

    for (const entry of parsed.entries) {
      const mapped = mapRepoPathToWorkspace(entry.path, repoPrefix);
      if (mapped === null) continue;
      let mappedOrig = entry.origPath;
      if (entry.origPath) {
        const maybeLocalOrig = mapRepoPathToWorkspace(entry.origPath, repoPrefix);
        mappedOrig = maybeLocalOrig !== null ? maybeLocalOrig : entry.origPath;
      }
      parsedEntries.push({
        ...entry,
        relPath: mapped,
        origPath: mappedOrig,
      });
    }
  }

  const ignoredPaths = new Set();
  const ignoredDirPaths = new Set();
  const changedEntries = [];

  for (const entry of parsedEntries) {
    if (entry.status === 'ignored') {
      const isDirEntry = entry.relPath.endsWith('/');
      const cleanPath = entry.relPath.replace(/\/+$/, '');
      if (cleanPath) {
        ignoredPaths.add(cleanPath);
        if (isDirEntry) {
          ignoredDirPaths.add(cleanPath);
        }
      }
    } else {
      changedEntries.push(entry);
    }
  }

  const rootNode = createDirNode(rootName, '');
  const nodeByPath = new Map([['', rootNode]]);
  let entryCount = 0;
  let truncated = false;

  function walkDir(absDir, relDir, parentNode) {
    if (truncated) return;
    let dirents;
    try {
      dirents = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirents) {
      if (entryCount >= maxEntries) {
        truncated = true;
        break;
      }

      const name = dirent.name;
      if (name === '.git') continue;

      const childRel = relDir ? `${relDir}/${name}` : name;
      const isDir = dirent.isDirectory();
      const isGitIgnored = ignoredPaths.has(childRel) || ignoredDirPaths.has(childRel);
      const isNonGitNoise = !isGitRepo && isDir && NON_GIT_NOISE_DIRS.has(name);
      const isIgnored = isGitIgnored || isNonGitNoise;

      if (isIgnored && !showIgnored) {
        continue;
      }

      entryCount += 1;

      if (isDir) {
        const shouldSkipRecurse = isIgnored;
        const dirNode = createDirNode(name, childRel, {
          ignored: isIgnored,
          truncated: shouldSkipRecurse,
        });
        parentNode.children.push(dirNode);
        nodeByPath.set(childRel, dirNode);
        if (!shouldSkipRecurse) {
          walkDir(join(absDir, name), childRel, dirNode);
        }
      } else {
        const fileNode = createFileNode(name, childRel, {
          ignored: isIgnored,
        });
        parentNode.children.push(fileNode);
        nodeByPath.set(childRel, fileNode);
      }
    }
  }

  walkDir(workspaceRoot, '', rootNode);

  function ensureParentDir(relDir) {
    if (!relDir) return rootNode;
    const existing = nodeByPath.get(relDir);
    if (existing && existing.isDirectory) return existing;

    const parts = relDir.split('/');
    let cursorNode = rootNode;
    let cursorPath = '';
    for (const part of parts) {
      cursorPath = cursorPath ? `${cursorPath}/${part}` : part;
      let nextNode = nodeByPath.get(cursorPath);
      if (!nextNode) {
        nextNode = createDirNode(part, cursorPath, { virtual: true });
        cursorNode.children.push(nextNode);
        nodeByPath.set(cursorPath, nextNode);
      }
      cursorNode = nextNode;
    }
    return cursorNode;
  }

  const counts = { total: 0, M: 0, A: 0, U: 0, D: 0, R: 0, C: 0 };

  for (const entry of changedEntries) {
    const cleanRel = entry.relPath.replace(/\/+$/, '');
    if (!cleanRel) continue;

    counts.total += 1;
    if (Object.prototype.hasOwnProperty.call(counts, entry.status)) {
      counts[entry.status] += 1;
    }

    const existing = nodeByPath.get(cleanRel);
    if (existing && !existing.isDirectory) {
      existing.status = entry.status;
      existing.xy = entry.xy;
      existing.statusDetail = entry.statusDetail;
      existing.origPath = entry.origPath;
      existing.deleted = entry.status === 'D';
    } else if (!existing) {
      const slashIdx = cleanRel.lastIndexOf('/');
      const parentRel = slashIdx === -1 ? '' : cleanRel.slice(0, slashIdx);
      const fileName = slashIdx === -1 ? cleanRel : cleanRel.slice(slashIdx + 1);
      const parentDir = ensureParentDir(parentRel);
      const virtualNode = createFileNode(fileName, cleanRel, {
        status: entry.status,
        xy: entry.xy,
        statusDetail: entry.statusDetail,
        origPath: entry.origPath,
        deleted: entry.status === 'D',
      });
      parentDir.children.push(virtualNode);
      nodeByPath.set(cleanRel, virtualNode);
    }
  }

  bubbleAndSortTree(rootNode);

  return {
    root: workspaceRoot,
    name: rootName,
    isGitRepo,
    repoRoot,
    branch,
    counts,
    truncated,
    tree: rootNode,
  };
}
