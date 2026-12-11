import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const envFile = join(__dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL must be set for tests');

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = 'test';
process.env.THROTTLE_DISABLED = 'true';
// Empty rather than deleted so ConfigModule does not re-populate it from .env.
process.env.REDIS_URL = '';
process.env.JWT_ACCESS_SECRET ||= 'test-secret-test-secret-test-secret-0123';
process.env.UPLOAD_DIR = join(tmpdir(), `taskflow-test-uploads-${process.pid}`);
process.env.WEBHOOK_ALLOW_PRIVATE = 'true';
process.env.APP_URL = 'http://app.test';
