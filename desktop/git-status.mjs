import { run } from './process.mjs';

const MAX_FILES = 120;

function parseNumstat(stdout) {
  const map = new Map();
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    if (!rawLine) continue;
    const parts = rawLine.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? 0 : (Number(parts[0]) || 0);
    const del = parts[1] === '-' ? 0 : (Number(parts[1]) || 0);
    let filePath = parts.slice(2).join('\t').trim();
    // Handle rename format "old => new" or "dir/{old => new}/file"
    if (filePath.includes(' => ')) {
      filePath = filePath
        .replace(/\{[^}]*=>\s*([^}]*)\}/g, '$1')
        .replace(/^.*=>\s*/, '');
    }
    if (!filePath) continue;
    const norm = filePath.replaceAll('\\', '/');
    const prev = map.get(norm) || { additions: 0, deletions: 0 };
    map.set(norm, { additions: prev.additions + add, deletions: prev.deletions + del });
  }
  return map;
}

function parseBranchHeader(headerLine) {
  let branch = null;
  let ahead = 0;
  let behind = 0;
  const raw = String(headerLine || '').replace(/^##\s*/, '').trim();
  if (!raw) return { branch, ahead, behind };
  if (/^No commits yet on\s+/i.test(raw)) {
    branch = raw.replace(/^No commits yet on\s+/i, '').trim() || null;
    return { branch, ahead, behind };
  }
  if (/^HEAD\s*\(no branch\)/i.test(raw)) {
    return { branch: 'HEAD', ahead: 0, behind: 0 };
  }
  const bracket = /\[([^\]]+)\]/.exec(raw);
  if (bracket) {
    const a = /ahead\s+(\d+)/i.exec(bracket[1]);
    const b = /behind\s+(\d+)/i.exec(bracket[1]);
    if (a) ahead = Number(a[1]) || 0;
    if (b) behind = Number(b[1]) || 0;
  }
  const branchPart = raw.split('...')[0].replace(/\s*\[.*$/, '').trim();
  branch = branchPart || null;
  return { branch, ahead, behind };
}

function mapPorcelainStatus(xy) {
  if (xy === '??') return { status: 'untracked', label: '?', staged: false };
  const idx = xy[0] || ' ';
  const wt = xy[1] || ' ';
  const staged = idx !== ' ' && idx !== '?';
  const code = (wt !== ' ' ? wt : idx).toUpperCase();
  if (code === 'A') return { status: 'added', label: 'A', staged };
  if (code === 'D') return { status: 'deleted', label: 'D', staged };
  if (code === 'R') return { status: 'renamed', label: 'R', staged };
  if (code === 'U') return { status: 'conflict', label: 'U', staged };
  return { status: 'modified', label: 'M', staged };
}

export async function readGitWorkspaceStatus(gitBin, cwd) {
  if (!gitBin || !cwd) {
    return { isRepo: false, branch: null, ahead: 0, behind: 0, totalChanged: 0, truncated: false, files: [] };
  }
  try {
    const statusRes = await run(
      gitBin,
      ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-b', '-uall'],
      { cwd, timeout: 8000 },
    );
    const lines = String(statusRes.stdout || '').split(/\r?\n/).filter(Boolean);
    const header = lines[0]?.startsWith('## ') ? parseBranchHeader(lines[0]) : { branch: null, ahead: 0, behind: 0 };
    const entries = lines[0]?.startsWith('## ') ? lines.slice(1) : lines;

    const [unstagedDiff, stagedDiff] = await Promise.all([
      run(gitBin, ['-c', 'core.quotepath=false', 'diff', '--numstat'], { cwd, timeout: 8000 }).catch(() => ({ stdout: '' })),
      run(gitBin, ['-c', 'core.quotepath=false', 'diff', '--cached', '--numstat'], { cwd, timeout: 8000 }).catch(() => ({ stdout: '' })),
    ]);
    const stats = parseNumstat(`${unstagedDiff.stdout || ''}\n${stagedDiff.stdout || ''}`);

    const files = [];
    for (const line of entries) {
      if (line.length < 4) continue;
      const xy = line.slice(0, 2);
      let filePath = line.slice(3).trim();
      if (xy.startsWith('R') || xy.startsWith('C')) {
        const arrow = filePath.indexOf(' -> ');
        if (arrow >= 0) filePath = filePath.slice(arrow + 4).trim();
      }
      if ((filePath.startsWith('"') && filePath.endsWith('"'))) {
        filePath = filePath.slice(1, -1);
      }
      const norm = filePath.replaceAll('\\', '/');
      if (!norm) continue;
      const info = mapPorcelainStatus(xy);
      const count = stats.get(norm) || { additions: 0, deletions: 0 };
      files.push({
        path: norm,
        status: info.status,
        label: info.label,
        staged: info.staged,
        additions: count.additions,
        deletions: count.deletions,
      });
    }

    const totalChanged = files.length;
    return {
      isRepo: true,
      branch: header.branch,
      ahead: header.ahead,
      behind: header.behind,
      totalChanged,
      truncated: totalChanged > MAX_FILES,
      files: files.slice(0, MAX_FILES),
    };
  } catch {
    return { isRepo: false, branch: null, ahead: 0, behind: 0, totalChanged: 0, truncated: false, files: [] };
  }
}
