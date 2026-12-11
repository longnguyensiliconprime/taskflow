import { isAbsolute, join, resolve } from 'node:path';

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const MB = 1024 * 1024;

/** Runtime settings read lazily so tests can override process.env before use. */
export const config = {
  appUrl: () => (process.env.APP_URL || process.env.WEB_ORIGIN?.split(',')[0]?.trim() || 'http://localhost:5173').replace(/\/$/, ''),
  isTest: () => process.env.NODE_ENV === 'test',
  redisUrl: () => process.env.REDIS_URL || '',
  uploadDir: () => {
    const dir = process.env.UPLOAD_DIR || 'storage/uploads';
    return isAbsolute(dir) ? dir : resolve(join(process.cwd(), dir));
  },
  maxFileBytes: () => num(process.env.MAX_FILE_MB, 10) * MB,
  workspaceQuotaBytes: () => num(process.env.WORKSPACE_QUOTA_MB, 500) * MB,
  maxFilesPerUpload: () => 10,
  smtp: () => ({
    host: process.env.SMTP_HOST || 'localhost',
    port: num(process.env.SMTP_PORT, 1025),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'TaskFlow <no-reply@taskflow.local>',
  }),
  webhookAllowPrivate: () => process.env.WEBHOOK_ALLOW_PRIVATE === 'true',
  lockout: () => ({ maxAttempts: num(process.env.LOGIN_MAX_ATTEMPTS, 5), lockMinutes: num(process.env.LOGIN_LOCK_MINUTES, 15) }),
};
