import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const roots = process.argv.slice(2);
const forbidden = [/(^|[/\\])pacsd(?:\.exe)?$/i, /postgres(?:ql)?/i, /local-stack/i, /aetheris-launcher/i, /local-admin\.env/i];
const hits = [];

function scan(path) {
  if (!existsSync(path)) throw new Error(`Remote artifact path does not exist: ${path}`);
  const stat = statSync(path);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) scan(join(path, entry));
    return;
  }
  if (forbidden.some((pattern) => pattern.test(path))) hits.push(path);
  // Also inspect reasonably sized executables/text manifests for local-stack
  // connection markers so a renamed embedded Service binary cannot pass only
  // because its filename changed.
  if (stat.size <= 64 * 1024 * 1024) {
    const content = readFileSync(path);
    const markers = ['postgres://pacs', 'local-admin.env', 'AETHERIS_LOCAL', '127.0.0.1:55432', '127.0.0.1:18443'];
    if (markers.some((marker) => content.includes(Buffer.from(marker)))) hits.push(`${path} (embedded Service marker)`);
  }
}

for (const root of roots) scan(resolve(root));
if (hits.length) {
  throw new Error(`Remote Viewer artifact contains Service components:\n${hits.join('\n')}`);
}

const tauriConfig = JSON.parse(readFileSync(resolve('src-tauri/tauri.conf.json'), 'utf8'));
const resourceEntries = Object.entries(tauriConfig.bundle?.resources ?? {});
for (const [source, destination] of resourceEntries) {
  const value = `${source}/${destination}`;
  if (forbidden.some((pattern) => pattern.test(value))) {
    throw new Error(`Remote tauri.conf.json bundles a Service resource: ${value}`);
  }
}
process.stdout.write(roots.length
  ? 'Remote Viewer artifact contains no embedded Service components.\n'
  : 'Remote Viewer configuration contains no embedded Service resources.\n');
