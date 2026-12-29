import zlib from 'node:zlib';
import { DbSyncStoreAdapter, type GzipCodec, type WebDavTransport } from '@mora/core/sync';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';

export class NodeWebDavTransport implements WebDavTransport {
  private readonly baseUrl: string;
  private readonly authHeader: string;

  constructor(options: { baseUrl: string; username: string; password: string }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    const token = Buffer.from(`${options.username}:${options.password}`, 'utf8').toString('base64');
    this.authHeader = `Basic ${token}`;
  }

  async request(req: {
    method: 'OPTIONS' | 'PROPFIND' | 'MKCOL' | 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
  }): Promise<{ status: number; headers: Record<string, string>; bodyBytes: Uint8Array }> {
    const cleanPath = req.path.replace(/^\/+/, '');
    const url = `${this.baseUrl}/${cleanPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 15_000);

    try {
      const headers: Record<string, string> = {
        Authorization: this.authHeader,
        'Accept-Encoding': 'identity',
        ...req.headers,
      };
      let fetchBody: BodyInit | undefined;
      if (typeof req.body === 'string') {
        fetchBody = req.body;
      } else if (req.body instanceof Uint8Array) {
        fetchBody = new Uint8Array(req.body);
      }

      const res = await fetch(url, {
        method: req.method,
        headers,
        body: fetchBody,
        signal: controller.signal,
      });

      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        outHeaders[k.toLowerCase()] = v;
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, headers: outHeaders, bodyBytes: buf };
    } finally {
      clearTimeout(timer);
    }
  }
}

export class NodeGzipCodec implements GzipCodec {
  async compress(raw: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(zlib.gzipSync(raw, { level: 6 }));
  }

  async decompress(gz: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(zlib.gunzipSync(gz));
  }
}

/**
 * Node.js store adapter unified onto `@mora/core/sync` `DbSyncStoreAdapter` so
 * CLI/MCP sync pulls materialize `agent_articles`, `user_notes`, `wordbooks`,
 * `custom_words`, `review_logs`, `user_settings`, and `fsrs_cards` identically
 * to Desktop and Mobile.
 */
export class NodeLocalStoreAdapter extends DbSyncStoreAdapter {
  constructor(db: NodeSqliteExecutor, _userRepo?: UserRepo) {
    super(db);
  }
}
