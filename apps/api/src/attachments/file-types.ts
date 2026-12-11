import { open } from 'node:fs/promises';
import { extname } from 'node:path';

type Kind = 'png' | 'jpeg' | 'gif' | 'webp' | 'pdf' | 'zip' | 'text';

/** Allowed extensions. SVG and HTML are excluded because browsers can execute script in them. */
const ALLOWED: Record<string, { mime: string; kind: Kind }> = {
  '.png': { mime: 'image/png', kind: 'png' },
  '.jpg': { mime: 'image/jpeg', kind: 'jpeg' },
  '.jpeg': { mime: 'image/jpeg', kind: 'jpeg' },
  '.gif': { mime: 'image/gif', kind: 'gif' },
  '.webp': { mime: 'image/webp', kind: 'webp' },
  '.pdf': { mime: 'application/pdf', kind: 'pdf' },
  '.txt': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.md': { mime: 'text/markdown; charset=utf-8', kind: 'text' },
  '.csv': { mime: 'text/csv; charset=utf-8', kind: 'text' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'zip' },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'zip' },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'zip' },
  '.zip': { mime: 'application/zip', kind: 'zip' },
};

export const ALLOWED_EXTENSIONS = Object.keys(ALLOWED);
export const PREVIEWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

const startsWith = (buf: Buffer, sig: number[] | string, offset = 0) => {
  const bytes = typeof sig === 'string' ? Buffer.from(sig, 'latin1') : Buffer.from(sig);
  return buf.length >= offset + bytes.length && buf.subarray(offset, offset + bytes.length).equals(bytes);
};

function matches(kind: Kind, head: Buffer, size: number): boolean {
  switch (kind) {
    case 'png':
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpeg':
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case 'gif':
      return startsWith(head, 'GIF87a') || startsWith(head, 'GIF89a');
    case 'webp':
      return startsWith(head, 'RIFF') && startsWith(head, 'WEBP', 8);
    case 'pdf':
      return startsWith(head, '%PDF-');
    case 'zip':
      return startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || (size === 22 && startsWith(head, [0x50, 0x4b, 0x05, 0x06]));
    case 'text':
      // No NUL bytes and valid UTF-8 in the sniffed prefix (a multi-byte char may be cut at the end).
      if (head.includes(0)) return false;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, Math.max(0, head.length - 4)));
        return true;
      } catch {
        return false;
      }
  }
}

/** Multer decodes multipart filenames as latin1; recover UTF-8 and strip anything path-like or invisible. */
export function cleanFilename(raw: string): string {
  let name = raw;
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
  if (!utf8.includes('\uFFFD')) name = utf8;
  name = name.normalize('NFC').replace(/[/\\]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (name.length > 200) {
    const ext = extname(name).slice(0, 20);
    name = name.slice(0, 200 - ext.length) + ext;
  }
  return name || 'file';
}

/** Returns the MIME type to store, or null when the file is not an allowed type. */
export async function detectType(path: string, filename: string, size: number): Promise<string | null> {
  const rule = ALLOWED[extname(filename).toLowerCase()];
  if (!rule) return null;
  const fh = await open(path, 'r');
  try {
    const head = Buffer.alloc(Math.min(8192, size));
    await fh.read(head, 0, head.length, 0);
    return matches(rule.kind, head, size) ? rule.mime : null;
  } finally {
    await fh.close();
  }
}
