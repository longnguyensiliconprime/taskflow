import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { mkdir, readdir, rename, rm, stat, copyFile, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { config } from '../common/config';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Local file storage outside the web root. Keys look like
 * <workspaceId>/<boardId>/<cardId>/<uuid> so deleting a card, board or
 * workspace removes one directory.
 */
@Injectable()
export class StorageService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Storage');

  constructor(private readonly prisma: PrismaService) {}

  root() {
    return config.uploadDir();
  }

  tmpDir() {
    return join(this.root(), '.tmp');
  }

  /** Resolves a key and refuses anything that escapes the storage root. */
  path(key: string) {
    const root = resolve(this.root());
    const p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw new Error('storage key escapes root');
    return p;
  }

  async put(tmpPath: string, key: string) {
    const dest = this.path(key);
    await mkdir(dirname(dest), { recursive: true });
    try {
      await rename(tmpPath, dest);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      await copyFile(tmpPath, dest);
      await unlink(tmpPath);
    }
  }

  async remove(key: string) {
    await rm(this.path(key), { force: true }).catch((e) => this.logger.warn(`remove ${key}: ${e.message}`));
  }

  /** Removes every file under a key prefix such as `<ws>/<board>`. */
  async removePrefix(...parts: string[]) {
    await rm(this.path(parts.join('/')), { recursive: true, force: true }).catch((e) => this.logger.warn(`remove ${parts.join('/')}: ${e.message}`));
  }

  async onApplicationBootstrap() {
    if (config.isTest()) return;
    await mkdir(this.tmpDir(), { recursive: true });
    void this.sweep().catch((e) => this.logger.warn(`sweep failed: ${e.message}`));
  }

  /**
   * Deletes files whose database row is gone (for example if the process died
   * between committing a delete and removing the directory) and stale temp uploads.
   */
  async sweep() {
    const root = this.root();
    const known = new Set((await this.prisma.attachment.findMany({ select: { storageKey: true } })).map((a) => a.storageKey));
    let removed = 0;
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (full === this.tmpDir()) continue;
          await walk(full);
          if ((await readdir(full)).length === 0) await rm(full, { recursive: true, force: true });
        } else if (!known.has(relative(root, full).split(sep).join('/'))) {
          await rm(full, { force: true });
          removed++;
        }
      }
    };
    await walk(root);
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    for (const f of await readdir(this.tmpDir()).catch(() => [])) {
      const p = join(this.tmpDir(), f);
      if ((await stat(p)).mtimeMs < dayAgo) await rm(p, { force: true });
    }
    if (removed) this.logger.log(`removed ${removed} orphaned files`);
  }
}
