import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8192;

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

function runGitAllowExit(args, cwd) {
  return execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    encoding: 'utf8',
  }).catch((err) => {
    if (err && typeof err.stdout === 'string') {
      return { stdout: err.stdout, stderr: err.stderr || '' };
    }
    throw err;
  });
}

async function hasHeadCommit(cwd) {
  try {
    await execFileAsync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd,
      windowsHide: true,
      timeout: GIT_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function readCappedBytes(absPath, maxBytes) {
  const fd = openSync(absPath, 'r');
  try {
    const st = statSync(absPath);
    const toRead = Math.min(st.size, maxBytes);
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return {
      buf: offset === toRead ? buf : buf.subarray(0, offset),
      size: st.size,
      truncated: st.size > maxBytes,
    };
  } finally {
    closeSync(fd);
  }
}

function splitTextLines(text) {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/**
 * Read-only preview for a workspace file (text, image, binary, or deleted).
 */
export function getFilePreview(workspaceRoot, relPath, absPath) {
  if (!existsSync(absPath)) {
    return {
      kind: 'deleted',
      relPath,
      message: 'File does not exist on disk (deleted).',
    };
  }

  const st = statSync(absPath);
  if (st.isDirectory()) {
    return {
      kind: 'empty',
      relPath,
      message: 'Path is a directory.',
    };
  }

  const ext = extname(absPath).toLowerCase();
  const mimeType = IMAGE_MIME[ext];
  if (mimeType) {
    if (st.size > MAX_IMAGE_BYTES) {
      return {
        kind: 'binary',
        relPath,
        size: st.size,
        message: `Image exceeds 10 MB preview limit (${st.size} bytes).`,
      };
    }
    const raw = readFileSync(absPath);
    const dataUrl = `data:${mimeType};base64,${raw.toString('base64')}`;
    return {
      kind: 'image',
      relPath,
      mimeType,
      dataUrl,
      size: st.size,
    };
  }

  const { buf, size, truncated } = readCappedBytes(absPath, MAX_TEXT_BYTES);
  if (isBinaryBuffer(buf)) {
    return {
      kind: 'binary',
      relPath,
      size,
      message: 'Binary file cannot be previewed as text.',
    };
  }

  const content = buf.toString('utf8');
  const lines = content.length === 0 ? [] : content.replace(/\r\n/g, '\n').split('\n');
  return {
    kind: 'text',
    relPath,
    content,
    lineCount: lines.length,
    size,
    truncated,
  };
}

/**
 * Parse unified diff stdout into structured hunks + line counts.
 */
export function parseUnifiedDiff(rawDiff) {
  const raw = String(rawDiff || '').replace(/\r\n/g, '\n');
  if (/^Binary files .* differ$/m.test(raw) || /^GIT binary patch$/m.test(raw)) {
    return { kind: 'binary', hunks: [], additions: 0, deletions: 0, rawDiff: raw };
  }

  const lines = raw.split('\n');
  const hunks = [];
  let currentHunk = null;
  let oldLine = 0;
  let newLine = 0;
  let additions = 0;
  let deletions = 0;

  for (const line of lines) {
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/.exec(line);
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1], 10);
      newLine = Number.parseInt(hunkMatch[2], 10);
      currentHunk = {
        header: line,
        lines: [],
      };
      hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('+')) {
      additions += 1;
      currentHunk.lines.push({
        type: 'add',
        oldLine: null,
        newLine,
        text: line.slice(1),
      });
      newLine += 1;
    } else if (line.startsWith('-')) {
      deletions += 1;
      currentHunk.lines.push({
        type: 'del',
        oldLine,
        newLine: null,
        text: line.slice(1),
      });
      oldLine += 1;
    } else if (line.startsWith('\\')) {
      currentHunk.lines.push({
        type: 'meta',
        oldLine: null,
        newLine: null,
        text: line,
      });
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'ctx',
        oldLine,
        newLine,
        text: line.slice(1),
      });
      oldLine += 1;
      newLine += 1;
    }
  }

  return {
    kind: hunks.length > 0 ? 'diff' : 'empty',
    hunks,
    additions,
    deletions,
    rawDiff: raw,
  };
}

/**
 * Read-only diff for modified, added, untracked, deleted, renamed, or conflicted files.
 */
export async function getFileDiff(
  workspaceRoot,
  relPath,
  absPath,
  { isGitRepo = true, status = 'M', origPath = null } = {},
) {
  if (!isGitRepo || status === 'U') {
    if (!existsSync(absPath)) {
      return {
        kind: 'deleted',
        relPath,
        additions: 0,
        deletions: 0,
        hunks: [],
        message: 'File does not exist on disk.',
      };
    }

    const preview = getFilePreview(workspaceRoot, relPath, absPath);
    if (preview.kind === 'image') {
      return { ...preview, relPath, additions: 0, deletions: 0, hunks: [] };
    }
    if (preview.kind === 'binary') {
      return {
        kind: 'binary',
        relPath,
        additions: 0,
        deletions: 0,
        hunks: [],
        message: 'Untracked binary file.',
      };
    }

    const textLines = splitTextLines(preview.content || '');
    const hunkLines = textLines.map((text, idx) => ({
      type: 'add',
      oldLine: null,
      newLine: idx + 1,
      text,
    }));
    return {
      kind: 'diff',
      relPath,
      hunks: textLines.length
        ? [{ header: `@@ -0,0 +1,${textLines.length} @@`, lines: hunkLines }]
        : [],
      additions: textLines.length,
      deletions: 0,
      truncated: Boolean(preview.truncated),
    };
  }

  const hasHead = await hasHeadCommit(workspaceRoot);
  const pathArgs = origPath && status === 'R' ? [relPath, origPath] : [relPath];
  const baseArgs = hasHead
    ? ['-c', 'core.quotepath=false', 'diff', '--no-color', '-M', '-U3', 'HEAD', '--', ...pathArgs]
    : ['-c', 'core.quotepath=false', 'diff', '--no-color', '-M', '-U3', '--cached', '--', ...pathArgs];

  let { stdout } = await runGitAllowExit(baseArgs, workspaceRoot);
  if (!stdout.trim() && existsSync(absPath)) {
    const fallback = await runGitAllowExit(
      ['-c', 'core.quotepath=false', 'diff', '--no-color', '-U3', '--', relPath],
      workspaceRoot,
    );
    stdout = fallback.stdout;
  }

  if (!stdout.trim()) {
    if (status === 'R' && origPath) {
      return {
        kind: 'empty',
        relPath,
        additions: 0,
        deletions: 0,
        hunks: [],
        message: `Renamed from ${origPath} (no content changes).`,
      };
    }
    return {
      kind: 'empty',
      relPath,
      additions: 0,
      deletions: 0,
      hunks: [],
      message: 'No textual diff.',
    };
  }

  let truncated = false;
  let cappedStdout = stdout;
  if (Buffer.byteLength(stdout, 'utf8') > MAX_TEXT_BYTES) {
    cappedStdout = Buffer.from(stdout, 'utf8').subarray(0, MAX_TEXT_BYTES).toString('utf8');
    truncated = true;
  }

  const parsed = parseUnifiedDiff(cappedStdout);
  if (parsed.kind === 'binary') {
    return {
      kind: 'binary',
      relPath,
      additions: 0,
      deletions: 0,
      hunks: [],
      message: 'Binary file changed.',
    };
  }

  if (parsed.kind === 'empty') {
    const renameHint = status === 'R' && origPath ? `Renamed from ${origPath} (no content changes).` : 'No textual diff.';
    return {
      kind: 'empty',
      relPath,
      additions: 0,
      deletions: 0,
      hunks: [],
      message: renameHint,
    };
  }

  return {
    kind: 'diff',
    relPath,
    hunks: parsed.hunks,
    additions: parsed.additions,
    deletions: parsed.deletions,
    truncated,
  };
}
