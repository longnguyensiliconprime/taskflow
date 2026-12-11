import { execSync } from 'node:child_process';
import { join } from 'node:path';
import './env';

export default function globalSetup() {
  execSync('node scripts/ensure-db.mjs && npx prisma migrate deploy', { cwd: join(__dirname, '..'), env: process.env, stdio: 'pipe' });
}
