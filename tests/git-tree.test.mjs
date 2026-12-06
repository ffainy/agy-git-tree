import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { getFileDiff, getFilePreview } from '../sidecars/git_tree/diff.mjs';
import { getWorkspaceTree, parsePorcelainZ } from '../sidecars/git_tree/git.mjs';
import { startSidecar } from '../sidecars/git_tree/main.mjs';
import { createWorkspaceSecurity, toLocalPath } from '../sidecars/git_tree/security.mjs';

function gitExec(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    windowsHide: true,
    encoding: 'utf8',
  });
}

function findNode(node, relPath) {
  if (!node) return null;
  if (node.relPath === relPath) return node;
  for (const c of node.children || []) {
    const found = findNode(c, relPath);
    if (found) return found;
  }
  return null;
}

test('parsePorcelainZ parses branch headers, renames, copies, Chinese paths, and ignored entries', () => {
  const raw = [
    '## main...origin/main [ahead 2, behind 1]',
    ' M src/app.js',
    'A  new file.txt',
    'R  dst/renamed.txt',
    'src/old.txt',
    'C  dst/copied.txt',
    'src/template.txt',
    ' D removed.txt',
    '?? 测试目录/中文 文件.md',
    '!! node_modules/',
    '',
  ].join('\0');

  const parsed = parsePorcelainZ(raw);
  assert.equal(parsed.branch.branch, 'main');
  assert.equal(parsed.branch.upstream, 'origin/main');
  assert.equal(parsed.branch.ahead, 2);
  assert.equal(parsed.branch.behind, 1);
  assert.equal(parsed.entries.length, 7);

  assert.deepEqual(parsed.entries[0].status, 'M');
  assert.equal(parsed.entries[0].path, 'src/app.js');

  assert.equal(parsed.entries[1].status, 'A');
  assert.equal(parsed.entries[1].path, 'new file.txt');

  assert.equal(parsed.entries[2].status, 'R');
  assert.equal(parsed.entries[2].path, 'dst/renamed.txt');
  assert.equal(parsed.entries[2].origPath, 'src/old.txt');

  assert.equal(parsed.entries[3].status, 'A');
  assert.equal(parsed.entries[3].path, 'dst/copied.txt');
  assert.equal(parsed.entries[3].origPath, 'src/template.txt');

  assert.equal(parsed.entries[4].status, 'D');
  assert.equal(parsed.entries[5].status, 'U');
  assert.equal(parsed.entries[5].path, '测试目录/中文 文件.md');
  assert.equal(parsed.entries[6].status, 'ignored');
  assert.equal(parsed.entries[6].path, 'node_modules/');

  const initial = parsePorcelainZ('## No commits yet on dev\0A  init.txt\0');
  assert.equal(initial.branch.branch, 'dev');
  assert.equal(initial.branch.initial, true);
  assert.equal(initial.entries.length, 1);

  const detached = parsePorcelainZ('## HEAD (no branch)\0');
  assert.equal(detached.branch.detached, true);
});

test('security module enforces root registration and blocks path traversal', () => {
  const base = mkdtempSync(join(tmpdir(), 'agy-sec-'));
  try {
    const ws = join(base, 'workspace');
    const outside = join(base, 'outside');
    mkdirSync(join(ws, 'sub'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(ws, 'sub', 'ok.txt'), 'hello', 'utf8');
    writeFileSync(join(outside, 'secret.txt'), 'secret', 'utf8');

    const uri = pathToFileURL(ws).href;
    assert.equal(toLocalPath(uri).toLowerCase(), ws.toLowerCase());

    const sec = createWorkspaceSecurity();
    const reg = sec.registerRoots([uri]);
    assert.equal(reg.roots.length, 1);

    const ok = sec.assertWithinRoot(ws, 'sub/ok.txt');
    assert.equal(ok.relPath, 'sub/ok.txt');
    assert.equal(ok.exists, true);

    assert.throws(() => sec.assertWithinRoot(ws, '../outside/secret.txt'), { status: 403 });
    assert.throws(() => sec.assertWithinRoot(outside, 'secret.txt'), { status: 403 });
    assert.throws(() => sec.assertWithinRoot(ws, 'sub/missing.txt', { allowMissing: false }), { status: 403 });

    const missingOk = sec.assertWithinRoot(ws, 'sub/missing.txt', { allowMissing: true });
    assert.equal(missingOk.exists, false);
    assert.equal(missingOk.relPath, 'sub/missing.txt');

    assert.throws(() => sec.assertWithinRoot(ws, '../outside/missing.txt', { allowMissing: true }), { status: 403 });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('real Git repository tree, virtual deleted directories, diffs, previews, and subdirectory workspace', async () => {
  const base = mkdtempSync(join(tmpdir(), 'agy-git-'));
  try {
    const repo = join(base, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(join(repo, '测试目录'), { recursive: true });
    mkdirSync(join(repo, 'gone-dir'), { recursive: true });
    mkdirSync(join(repo, 'subpkg'), { recursive: true });

    gitExec(repo, ['init', '-b', 'main']);
    gitExec(repo, ['config', 'user.email', 'test@example.com']);
    gitExec(repo, ['config', 'user.name', 'Test User']);

    writeFileSync(join(repo, '.gitignore'), '.env\nnode_modules/\n', 'utf8');
    writeFileSync(join(repo, 'src', 'mod.js'), 'line1\nline2\nline3\n', 'utf8');
    writeFileSync(join(repo, 'src', 'keep.js'), 'const x = 1;\n', 'utf8');
    writeFileSync(join(repo, '测试目录', '中文文件.txt'), '第一行\n第二行\n', 'utf8');
    writeFileSync(join(repo, 'gone-dir', 'deleted.txt'), 'alpha\nbeta\n', 'utf8');
    writeFileSync(join(repo, 'old-name.txt'), 'rename body\nline two\n', 'utf8');
    writeFileSync(join(repo, 'subpkg', 'inner.txt'), 'before\n', 'utf8');

    // 1x1 PNG pixel
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    writeFileSync(join(repo, 'pixel.png'), Buffer.from(pngBase64, 'base64'));

    gitExec(repo, ['add', '.']);
    gitExec(repo, ['commit', '-m', 'init']);

    // Mutate workspace: M, A, U, D (in deleted dir), R, ignored
    writeFileSync(join(repo, 'src', 'mod.js'), 'line1\nline2-edited\nline3\nline4\n', 'utf8');
    writeFileSync(join(repo, 'src', 'staged.js'), 'export const a = 1;\n', 'utf8');
    gitExec(repo, ['add', 'src/staged.js']);

    writeFileSync(join(repo, '测试目录', '未跟踪.txt'), 'new untracked\nsecond\n', 'utf8');

    rmSync(join(repo, 'gone-dir'), { recursive: true, force: true });
    gitExec(repo, ['mv', 'old-name.txt', 'new-name.txt']);
    writeFileSync(join(repo, 'subpkg', 'inner.txt'), 'after\n', 'utf8');

    writeFileSync(join(repo, '.env'), 'SECRET=1\n', 'utf8');
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');

    // 1. Tree without ignored
    const treeRes = await getWorkspaceTree(repo, { showIgnored: false });
    assert.equal(treeRes.isGitRepo, true);
    assert.equal(treeRes.branch.branch, 'main');
    assert.equal(findNode(treeRes.tree, '.env'), null);
    assert.equal(findNode(treeRes.tree, 'node_modules'), null);

    const modNode = findNode(treeRes.tree, 'src/mod.js');
    assert.equal(modNode.status, 'M');
    const stagedNode = findNode(treeRes.tree, 'src/staged.js');
    assert.equal(stagedNode.status, 'A');
    const untrackedNode = findNode(treeRes.tree, '测试目录/未跟踪.txt');
    assert.equal(untrackedNode.status, 'U');
    const deletedDir = findNode(treeRes.tree, 'gone-dir');
    assert.equal(deletedDir.virtual, true);
    assert.equal(deletedDir.bubbleStatus, 'D');
    assert.equal(deletedDir.changedCount, 1);
    const deletedNode = findNode(treeRes.tree, 'gone-dir/deleted.txt');
    assert.equal(deletedNode.status, 'D');
    assert.equal(deletedNode.deleted, true);

    const renamedNode = findNode(treeRes.tree, 'new-name.txt');
    assert.equal(renamedNode.status, 'R');
    assert.equal(renamedNode.origPath, 'old-name.txt');

    const srcDir = findNode(treeRes.tree, 'src');
    assert.equal(srcDir.bubbleStatus, 'M');
    assert.equal(srcDir.changedCount, 2);

    // 2. Tree with ignored shown
    const treeWithIgnored = await getWorkspaceTree(repo, { showIgnored: true });
    const envNode = findNode(treeWithIgnored.tree, '.env');
    assert.equal(envNode.ignored, true);
    const nmNode = findNode(treeWithIgnored.tree, 'node_modules');
    assert.equal(nmNode.ignored, true);
    assert.equal(nmNode.truncated, true);

    // 3. Diffs
    const modDiff = await getFileDiff(repo, 'src/mod.js', join(repo, 'src', 'mod.js'), {
      isGitRepo: true,
      status: 'M',
    });
    assert.equal(modDiff.kind, 'diff');
    assert.equal(modDiff.additions, 2);
    assert.equal(modDiff.deletions, 1);

    const stagedDiff = await getFileDiff(repo, 'src/staged.js', join(repo, 'src', 'staged.js'), {
      isGitRepo: true,
      status: 'A',
    });
    assert.equal(stagedDiff.kind, 'diff');
    assert.equal(stagedDiff.additions, 1);

    const untrackedDiff = await getFileDiff(repo, '测试目录/未跟踪.txt', join(repo, '测试目录', '未跟踪.txt'), {
      isGitRepo: true,
      status: 'U',
    });
    assert.equal(untrackedDiff.kind, 'diff');
    assert.equal(untrackedDiff.additions, 2);
    assert.equal(untrackedDiff.deletions, 0);

    const deletedDiff = await getFileDiff(repo, 'gone-dir/deleted.txt', join(repo, 'gone-dir', 'deleted.txt'), {
      isGitRepo: true,
      status: 'D',
    });
    assert.equal(deletedDiff.kind, 'diff');
    assert.equal(deletedDiff.deletions, 2);

    const renamedDiff = await getFileDiff(repo, 'new-name.txt', join(repo, 'new-name.txt'), {
      isGitRepo: true,
      status: 'R',
      origPath: 'old-name.txt',
    });
    assert.ok(renamedDiff.kind === 'empty' || renamedDiff.kind === 'diff');

    // 4. Previews
    const textPreview = getFilePreview(repo, '测试目录/中文文件.txt', join(repo, '测试目录', '中文文件.txt'));
    assert.equal(textPreview.kind, 'text');
    assert.match(textPreview.content, /第一行/);

    const imgPreview = getFilePreview(repo, 'pixel.png', join(repo, 'pixel.png'));
    assert.equal(imgPreview.kind, 'image');
    assert.ok(imgPreview.dataUrl.startsWith('data:image/png;base64,'));

    const delPreview = getFilePreview(repo, 'gone-dir/deleted.txt', join(repo, 'gone-dir', 'deleted.txt'));
    assert.equal(delPreview.kind, 'deleted');

    // Binary check
    writeFileSync(join(repo, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const binPreview = getFilePreview(repo, 'bin.dat', join(repo, 'bin.dat'));
    assert.equal(binPreview.kind, 'binary');

    // 5. Subdirectory workspace
    const subTree = await getWorkspaceTree(join(repo, 'subpkg'), { showIgnored: false });
    assert.equal(subTree.isGitRepo, true);
    const innerNode = findNode(subTree.tree, 'inner.txt');
    assert.equal(innerNode.status, 'M');
    assert.equal(findNode(subTree.tree, 'src/mod.js'), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('non-Git workspace falls back gracefully', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-nongit-'));
  try {
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'readme.md'), '# hello\n', 'utf8');
    const res = await getWorkspaceTree(dir, { showIgnored: false });
    assert.equal(res.isGitRepo, false);
    assert.equal(res.counts.total, 0);
    assert.ok(findNode(res.tree, 'docs/readme.md'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SidecarApp HTTP server serves static assets, enforces token auth, and returns tree/diff/preview', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'agy-http-'));
  const prevEnv = { ...process.env };
  let runtime = null;

  try {
    gitExec(repo, ['init', '-b', 'main']);
    gitExec(repo, ['config', 'user.email', 'test@example.com']);
    gitExec(repo, ['config', 'user.name', 'Test User']);
    writeFileSync(join(repo, 'hello.txt'), 'one\n', 'utf8');
    gitExec(repo, ['add', '.']);
    gitExec(repo, ['commit', '-m', 'init']);
    writeFileSync(join(repo, 'hello.txt'), 'one\ntwo\n', 'utf8');

    const token = 'test-token-12345';
    process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
    process.env.ANTIGRAVITY_CSRF_TOKEN = 'csrf-test';
    process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

    runtime = await startSidecar({ enableWatchdog: false });
    const port = runtime.server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Git Tree/);

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);

    // Unauthenticated POST should fail with 401
    const unauthRes = await fetch(`${baseUrl}/api/tree`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: repo }),
    });
    assert.equal(unauthRes.status, 401);

    const authHeaders = {
      'Content-Type': 'application/json',
      'X-Sidecar-Token': token,
    };

    const regRes = await fetch(`${baseUrl}/api/workspace/register`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ workspaceUris: [pathToFileURL(repo).href] }),
    });
    assert.equal(regRes.status, 200);
    const regJson = await regRes.json();
    assert.equal(regJson.roots.length, 1);

    const registeredPath = regJson.roots[0].path;

    const verRes = await fetch(`${baseUrl}/api/watch-version`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ root: registeredPath }),
    });
    assert.equal(verRes.status, 200);
    const verJson = await verRes.json();
    assert.ok(verJson.version >= 1);

    const treeRes = await fetch(`${baseUrl}/api/tree`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ root: registeredPath, showIgnored: false }),
    });
    assert.equal(treeRes.status, 200);
    const treeJson = await treeRes.json();
    assert.equal(findNode(treeJson.tree, 'hello.txt').status, 'M');

    const diffRes = await fetch(`${baseUrl}/api/file/diff`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ root: registeredPath, relPath: 'hello.txt', status: 'M', isGitRepo: true }),
    });
    assert.equal(diffRes.status, 200);
    const diffJson = await diffRes.json();
    assert.equal(diffJson.additions, 1);

    const previewRes = await fetch(`${baseUrl}/api/file/preview`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ root: registeredPath, relPath: 'hello.txt' }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = await previewRes.json();
    assert.equal(previewJson.kind, 'text');

    const traversalRes = await fetch(`${baseUrl}/api/file/preview`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ root: registeredPath, relPath: '../escape.txt' }),
    });
    assert.equal(traversalRes.status, 403);
  } finally {
    if (runtime) {
      await runtime.shutdown('test');
    }
    process.env = prevEnv;
    rmSync(repo, { recursive: true, force: true });
  }
});
