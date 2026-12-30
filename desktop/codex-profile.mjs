import { homedir } from 'node:os';
import { isAbsolute, join, normalize, resolve } from 'node:path';

const normalized = path => process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path);

export function codexEnvironment(profile, inherited = process.env, extraEnv = null) {
  if (!profile || !isAbsolute(profile)) throw new Error('TrioDock 的 Codex 执行目录未配置');
  const existing = [join(homedir(), '.codex'), inherited.CODEX_HOME].filter(Boolean);
  if (existing.some(path => normalized(resolve(path)) === normalized(profile))) {
    throw new Error('TrioDock 需要独立的 Codex 执行目录');
  }
  const env = { ...inherited };
  for (const name of Object.keys(env)) {
    if (['CODEX_HOME', 'CODEX_SQLITE_HOME', 'CODEX_THREAD_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN', 'TRIODOCK_CODEX_API_KEY'].includes(name.toUpperCase())) delete env[name];
  }
  const merged = { ...env, CODEX_HOME: profile, CODEX_SQLITE_HOME: profile };
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v !== undefined && v !== null && v !== '') merged[k] = String(v);
    }
  }
  return merged;
}

export const codexProfileArgs = ['-c', "cli_auth_credentials_store='file'"];
