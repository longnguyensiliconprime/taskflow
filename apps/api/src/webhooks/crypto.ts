import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { jwtSecret } from '../auth/jwt-secret';

/** 32-byte key from ENCRYPTION_KEY (base64), or derived from the JWT secret when unset. */
function key(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (raw) {
    const k = Buffer.from(raw, 'base64');
    if (k.length === 32) return k;
    return createHash('sha256').update(raw).digest();
  }
  return Buffer.from(hkdfSync('sha256', jwtSecret(), 'taskflow', 'webhook-secret-encryption', 32));
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(enc: string): string {
  const [iv, tag, data] = enc.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

/** Signature over `<timestamp>.<body>`; receivers should reject stale timestamps to block replays. */
export function sign(secret: string, timestamp: number, body: string) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}
