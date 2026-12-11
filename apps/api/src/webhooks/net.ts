import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';

/** Addresses a webhook must never reach: loopback, private, link-local (cloud metadata), CGNAT, multicast, reserved. */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['64:ff9b::', 96],
] as const) blocked.addSubnet(net, prefix, 'ipv6');

export function isBlockedAddress(address: string): boolean {
  const v4mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (v4mapped) return blocked.check(v4mapped, 'ipv4');
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) return blocked.check(address, 'ipv6');
  return true;
}

/** Static checks on a webhook URL; the resolved address is checked again on every delivery. */
export function validateWebhookUrl(raw: string, allowPrivate: boolean): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'WEBHOOK_URL_INVALID';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'WEBHOOK_URL_INVALID';
  if (u.username || u.password) return 'WEBHOOK_URL_INVALID';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && isBlockedAddress(host)))) return 'WEBHOOK_URL_NOT_ALLOWED';
  return null;
}

export interface PostResult {
  status: number | null;
  error: string | null;
  durationMs: number;
}

/**
 * POSTs JSON without following redirects. The DNS lookup is wrapped so a
 * hostname that resolves (or re-resolves) to a blocked address is refused at
 * connect time, which also defeats DNS rebinding.
 */
export function postJson(url: string, body: string, headers: Record<string, string>, opts: { timeoutMs: number; allowPrivate: boolean }): Promise<PostResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const done = (status: number | null, error: string | null) => resolve({ status, error, durationMs: Date.now() - started });
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return done(null, 'invalid url');
    }
    const lookup = (hostname: string, options: object, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
      dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
        if (err) return cb(err, []);
        const list = addresses ?? [];
        if (!opts.allowPrivate && (list.length === 0 || list.some((a) => isBlockedAddress(a.address)))) {
          return cb(Object.assign(new Error('destination address not allowed'), { code: 'EBLOCKED' }), []);
        }
        if ((options as { all?: boolean }).all) return cb(null, list);
        cb(null, list[0].address, list[0].family);
      });
    };
    // Node skips `lookup` for literal IPs, so check those here (covers URLs saved while private targets were allowed).
    const literal = u.hostname.replace(/^\[|\]$/g, '');
    if (!opts.allowPrivate && isIP(literal) && isBlockedAddress(literal)) return done(null, 'destination address not allowed');
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body).toString() }, lookup: lookup as never, timeout: opts.timeoutMs },
      (res) => {
        // Drain at most a few KB so a huge response cannot tie up the worker.
        let read = 0;
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read > 4096) res.destroy();
        });
        res.on('close', () => done(res.statusCode ?? null, null));
        res.on('error', () => done(res.statusCode ?? null, null));
      },
    );
    // `timeout` above only fires on idle sockets; this caps the whole exchange so a trickling endpoint cannot hold a worker.
    const deadline = setTimeout(() => req.destroy(new Error('timeout')), opts.timeoutMs);
    req.on('close', () => clearTimeout(deadline));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => done(null, e.message.slice(0, 300)));
    req.end(body);
  });
}
