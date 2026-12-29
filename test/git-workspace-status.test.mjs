import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSafeRelativeGitPath, readGitWorkspaceDiff, readGitWorkspaceStatus } from '../desktop/git-status.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

test('readGitWorkspaceStatus handles non-git directories gracefully', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-nongit-'));
  try {
    const res = await readGitWorkspaceStatus('git', dir);
    assert.equal(res.isRepo, false);
    assert.equal(res.totalChanged, 0);
    assert.deepEqual(res.files, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readGitWorkspaceStatus reports branch, modified, staged, untracked, and Unicode paths with line counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-gitstat-'));
  try {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.email', 'test@example.com']);
    git(dir, ['config', 'user.name', 'Test User']);
    writeFileSync(join(dir, 'app.js'), 'const a = 1;\nconst b = 2;\n', 'utf8');
    writeFileSync(join(dir, '说明.md'), '初始说明\n', 'utf8');
    git(dir, ['add', '.']);
    git(dir, ['commit', '-m', 'init']);

    // Modified unstaged file
    writeFileSync(join(dir, 'app.js'), 'const a = 10;\nconst b = 2;\nconst c = 3;\n', 'utf8');
    // Staged new file
    writeFileSync(join(dir, 'staged.txt'), 'hello\n', 'utf8');
    git(dir, ['add', 'staged.txt']);
    // Untracked Chinese file
    writeFileSync(join(dir, '笔记.md'), '草稿\n', 'utf8');

    const res = await readGitWorkspaceStatus('git', dir);
    assert.equal(res.isRepo, true);
    assert.equal(res.branch, 'main');
    assert.equal(res.totalChanged, 3);

    const app = res.files.find(f => f.path === 'app.js');
    assert.ok(app);
    assert.equal(app.status, 'modified');
    assert.equal(app.additions, 2);
    assert.equal(app.deletions, 1);

    const staged = res.files.find(f => f.path === 'staged.txt');
    assert.ok(staged);
    assert.equal(staged.status, 'added');
    assert.equal(staged.staged, true);

    const zh = res.files.find(f => f.path === '笔记.md');
    assert.ok(zh);
    assert.equal(zh.status, 'untracked');
    assert.equal(zh.label, '?');

    const diffApp = await readGitWorkspaceDiff('git', dir, 'app.js');
    assert.equal(diffApp.empty, false);
    assert.ok(diffApp.diff.includes('-const a = 1;'));
    assert.ok(diffApp.diff.includes('+const a = 10;'));

    const diffStaged = await readGitWorkspaceDiff('git', dir, 'staged.txt');
    assert.equal(diffStaged.empty, false);
    assert.ok(diffStaged.diff.includes('+hello'));

    assert.equal(isSafeRelativeGitPath('../secret.txt'), false);
    assert.equal(isSafeRelativeGitPath('C:\\Windows\\system32'), false);
    assert.equal(isSafeRelativeGitPath('/etc/passwd'), false);
    assert.equal(isSafeRelativeGitPath('src/app.js'), true);
    const badDiff = await readGitWorkspaceDiff('git', dir, '../secret.txt');
    assert.equal(badDiff.empty, true);
    assert.equal(badDiff.diff, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
