import { homedir } from 'node:os';
import { isAbsolute, join, normalize, resolve } from 'node:path';

const normalized = path => process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path);

export function codexEnvironment(profile, inherited = process.env) {
  if (!profile || !isAbsolute(profile)) throw new Error('TrioDock 的 Codex 执行目录未配置');
  const existing = [join(homedir(), '.codex'), inherited.CODEX_HOME].filter(Boolean);
  if (existing.some(path => normalized(resolve(path)) === normalized(profile))) {
    throw new Error('TrioDock 需要独立的 Codex 执行目录');
  }
  const env = { ...inherited };
  for (const name of Object.keys(env)) {
    if (['CODEX_HOME', 'CODEX_SQLITE_HOME', 'CODEX_THREAD_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN'].includes(name.toUpperCase())) delete env[name];
  }
  return { ...env, CODEX_HOME: profile, CODEX_SQLITE_HOME: profile };
}

export const codexProfileArgs = ['-c', "cli_auth_credentials_store='file'"];
