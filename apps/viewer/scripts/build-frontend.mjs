import { spawnSync } from 'node:child_process';

const remoteOnly = process.argv.includes('--remote');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const env = { ...process.env };
if (remoteOnly) env.VITE_REMOTE_ONLY = '1';
if (process.env.AETHERIS_SERVICE_URL) env.VITE_PACS_SERVER_URL = process.env.AETHERIS_SERVICE_URL;

const result = spawnSync(npm, ['run', 'build'], { stdio: 'inherit', env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
