// One command for local development: checks services, applies migrations, then starts API and web.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps/api');
const envFile = join(api, '.env');

if (!existsSync(envFile)) {
  copyFileSync(join(api, '.env.example'), envFile);
  const secret = randomBytes(48).toString('base64url');
  writeFileSync(envFile, readFileSync(envFile, 'utf8').replace(/^JWT_ACCESS_SECRET=.*$/m, `JWT_ACCESS_SECRET=${secret}`));
  console.log('Created apps/api/.env from .env.example (with a random JWT secret). Check DATABASE_URL in it.');
}
const env = { ...Object.fromEntries(Object.entries(parseEnv(readFileSync(envFile, 'utf8')))), ...process.env };

function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const reachable = (host, port) =>
  new Promise((resolve) => {
    const s = connect({ host, port, timeout: 1500 });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
    s.once('timeout', () => (s.destroy(), resolve(false)));
  });

const hostPort = (url, defPort) => {
  const u = new URL(url);
  return [u.hostname === 'localhost' ? '127.0.0.1' : u.hostname, Number(u.port || defPort)];
};

const checks = [
  { name: 'PostgreSQL', url: env.DATABASE_URL, def: 5432, required: true, hint: 'brew services start postgresql@18' },
  { name: 'Redis', url: env.REDIS_URL, def: 6379, required: true, hint: 'brew services start redis' },
  { name: 'Mailpit (SMTP)', url: `smtp://${env.SMTP_HOST || 'localhost'}:${env.SMTP_PORT || 1025}`, def: 1025, required: false, hint: 'brew services start mailpit (emails will fail to send without it)' },
];
let failed = false;
for (const c of checks) {
  if (!c.url) {
    console.log(`✗ ${c.name}: not configured in apps/api/.env`);
    failed ||= c.required;
    continue;
  }
  const ok = await reachable(...hostPort(c.url, c.def));
  console.log(`${ok ? '✓' : c.required ? '✗' : '!'} ${c.name}${ok ? '' : ` is not reachable. Start it with: ${c.hint}`}`);
  if (!ok && c.required) failed = true;
}
if (failed) process.exit(1);

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run('node', ['scripts/ensure-db.mjs'], api);
run('npx', ['prisma', 'migrate', 'deploy'], api);
run('npx', ['prisma', 'generate'], api);

console.log('\nAPI  http://localhost:3000/api (Swagger: /api/docs)\nWeb  http://localhost:5173\nMail http://localhost:8025\n');
const child = spawn('npx', ['concurrently', '-k', '-n', 'api,web', '-c', 'blue,green', 'npm run dev -w apps/api', 'npm run dev -w apps/web'], {
  cwd: root,
  stdio: 'inherit',
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
