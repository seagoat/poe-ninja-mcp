import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface CacheEntry<T> {
  key: string;
  fetchedAt: string;
  expiresAt: string;
  data: T;
}

export class DiskTtlCache {
  private readonly dir: string;

  constructor(cacheDir: string) {
    this.dir = cacheDir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private filePathFor(key: string): string {
    const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
    const safe = key.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
    return path.join(this.dir, `${safe}_${hash}.json`);
  }

  get<T>(key: string, allowStale = false): { hit: boolean; stale: boolean; entry?: CacheEntry<T> } {
    const file = this.filePathFor(key);
    if (!fs.existsSync(file)) return { hit: false, stale: false };
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheEntry<T>;
      const expMs = Date.parse(parsed.expiresAt);
      const isExpired = !Number.isFinite(expMs) || Date.now() > expMs;
      if (isExpired && !allowStale) {
        return { hit: false, stale: true, entry: parsed };
      }
      return { hit: true, stale: isExpired, entry: parsed };
    } catch {
      return { hit: false, stale: false };
    }
  }

  set<T>(key: string, data: T, ttlMs: number): CacheEntry<T> {
    const now = Date.now();
    const entry: CacheEntry<T> = {
      key,
      fetchedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      data
    };
    const file = this.filePathFor(key);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry), 'utf8');
    fs.renameSync(tmp, file);
    return entry;
  }

  stats(): { dir: string; fileCount: number; totalBytes: number } {
    if (!fs.existsSync(this.dir)) {
      return { dir: this.dir, fileCount: 0, totalBytes: 0 };
    }
    const files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    let totalBytes = 0;
    for (const f of files) {
      try {
        totalBytes += fs.statSync(path.join(this.dir, f)).size;
      } catch {
        // ignore
      }
    }
    return { dir: this.dir, fileCount: files.length, totalBytes };
  }
}

export class PoliteHttpClient {
  private readonly minIntervalMs: number;
  private readonly userAgent: string;
  private lastRequestAt = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(opts?: { minIntervalMs?: number; userAgent?: string }) {
    this.minIntervalMs = opts?.minIntervalMs ?? 800;
    this.userAgent =
      opts?.userAgent ??
      'poe-ninja-mcp/0.1 (personal PoE build copilot; cached polite client)';
  }

  async getText(url: string, accept = 'application/json, text/plain;q=0.9'): Promise<{ status: number; text: string }> {
    const run = async (): Promise<{ status: number; text: string }> => {
      const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
      this.lastRequestAt = Date.now();
      const res = await fetch(url, {
        headers: {
          'User-Agent': this.userAgent,
          Accept: accept
        },
        signal: AbortSignal.timeout(15000)
      });
      const text = await res.text();
      return { status: res.status, text };
    };
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
