import { spawnSync } from 'node:child_process';

const remoteOnly = process.argv.includes('--remote');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const env = { ...process.env };
if (remoteOnly) env.VITE_REMOTE_ONLY = '1';
if (process.env.AETHERIS_SERVICE_URL) env.VITE_PACS_SERVER_URL = process.env.AETHERIS_SERVICE_URL;

// Windows 上 Node ≥20.12 禁止无 shell 直接 spawn .cmd（CVE-2024-27980，EINVAL）
const result = spawnSync(npm, ['run', 'build'], { stdio: 'inherit', env, shell: process.platform === 'win32' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
