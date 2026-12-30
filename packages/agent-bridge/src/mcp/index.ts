#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CLI_EXIT_CODE, MoraBridgeError } from '../config/errors.ts';
import { MoraBridgeRuntime } from '../runtime.ts';
import { createMoraMcpServer } from './server.ts';

function parseMcpArgs(argv: string[]): {
  mode: 'stdio' | 'http';
  port: number;
  dataDir?: string;
  allowSystemDrive: boolean;
} {
  let mode: 'stdio' | 'http' = 'stdio';
  let port = 38417;
  let dataDir: string | undefined;
  let allowSystemDrive = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--http') {
      mode = 'http';
    } else if (arg === '--stdio') {
      mode = 'stdio';
    } else if (arg === '--port' && argv[i + 1] !== undefined) {
      const parsed = Number.parseInt(argv[++i] ?? '', 10);
      port = Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : 38417;
    } else if (arg === '--data-dir' && argv[i + 1] !== undefined) {
      dataDir = argv[++i];
    } else if (arg === '--allow-system-drive') {
      allowSystemDrive = true;
    }
  }
  return { mode, port, dataDir, allowSystemDrive };
}

export interface ResolvedMcpToken {
  token: string;
  source: 'env' | 'file';
  tokenPath?: string;
}

/**
 * Resolves the HTTP MCP Bearer token:
 * 1. `process.env.MORA_MCP_TOKEN` (for Desktop-managed or explicit fixed auth)
 * 2. Persistent `<stateDir>/mcp-token` (generated once with 24 random bytes and reused across restarts)
 * Callers must NEVER log the raw token value.
 */
export function resolveOrCreateMcpToken(stateDir: string): ResolvedMcpToken {
  const fromEnv = process.env.MORA_MCP_TOKEN?.trim();
  if (fromEnv) {
    return { token: fromEnv, source: 'env' };
  }

  fs.mkdirSync(stateDir, { recursive: true });
  const tokenPath = path.join(stateDir, 'mcp-token');
  if (fs.existsSync(tokenPath)) {
    try {
      const existing = fs.readFileSync(tokenPath, 'utf8').trim();
      if (existing.length > 0) {
        return { token: existing, source: 'file', tokenPath };
      }
    } catch {
      // regenerate cleanly below if unreadable/corrupt
    }
  }

  const generated = crypto.randomBytes(24).toString('hex');
  const tmpPath = `${tokenPath}.tmp`;
  fs.writeFileSync(tmpPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, tokenPath);
  return { token: generated, source: 'file', tokenPath };
}

export function isBearerAuthorized(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const expected = Buffer.from(`Bearer ${expectedToken}`, 'utf8');
  const actual = Buffer.from(authHeader, 'utf8');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/**
 * Stateless Streamable HTTP request handler factory.
 * Allocates an isolated `McpServer` + `StreamableHTTPServerTransport` per HTTP request
 * so concurrent requests never clobber `_transport` or cross-talk responses.
 */
export function createMcpHttpRequestHandler(
  runtime: MoraBridgeRuntime,
  bearerToken: string,
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (!isBearerAuthorized(req.headers.authorization, bearerToken)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const reqServer = createMoraMcpServer(runtime);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      void transport.close().catch(() => {});
      void reqServer.close().catch(() => {});
    };

    res.once('close', cleanup);
    try {
      await reqServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      cleanup();
      runtime.log(
        'ERROR',
        `HTTP MCP request error: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          }),
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}

export async function runMcpServer(argv: string[] = process.argv.slice(2)): Promise<void> {
  const opts = parseMcpArgs(argv);
  const runtime = await MoraBridgeRuntime.create({
    dataDir: opts.dataDir,
    allowSystemDrive: opts.allowSystemDrive,
  });

  if (opts.mode === 'stdio') {
    const server = createMoraMcpServer(runtime);
    const shutdown = async () => {
      await server.close().catch(() => {});
      await runtime.close().catch(() => {});
    };
    process.once('SIGINT', () => {
      void shutdown().finally(() => process.exit(CLI_EXIT_CODE.OK));
    });
    process.once('SIGTERM', () => {
      void shutdown().finally(() => process.exit(CLI_EXIT_CODE.OK));
    });

    runtime.log(
      'INFO',
      `Starting Mora MCP Server (stdio) device=${runtime.config.deviceId} dataDir=${runtime.dataDir}`,
    );
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  // Strictly loopback-only stateless Streamable HTTP mode with stable Bearer auth (never logged)
  const resolvedToken = resolveOrCreateMcpToken(runtime.layout.stateDir);
  const handler = createMcpHttpRequestHandler(runtime, resolvedToken.token);
  const httpServer = http.createServer((req, res) => {
    void handler(req, res);
  });

  const shutdown = async () => {
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    await runtime.close().catch(() => {});
  };
  process.once('SIGINT', () => {
    void shutdown().finally(() => process.exit(CLI_EXIT_CODE.OK));
  });
  process.once('SIGTERM', () => {
    void shutdown().finally(() => process.exit(CLI_EXIT_CODE.OK));
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(opts.port, '127.0.0.1', () => {
      const addr = httpServer.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : opts.port;
      const authDesc =
        resolvedToken.source === 'env'
          ? 'env:MORA_MCP_TOKEN'
          : `file:${resolvedToken.tokenPath ?? path.join(runtime.layout.stateDir, 'mcp-token')}`;
      runtime.log(
        'INFO',
        `Mora MCP HTTP listening strictly on http://127.0.0.1:${boundPort} device=${runtime.config.deviceId} dataDir=${runtime.dataDir} auth=${authDesc}`,
      );
      resolve();
    });
  });
}

function isDirectEntryModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntryModule()) {
  runMcpServer().catch((err) => {
    if (err instanceof MoraBridgeError) {
      process.stderr.write(`[ERROR] ${err.code}: ${err.message}\n`);
      process.exit(err.toCliExitCode());
    }
    process.stderr.write(
      `[ERROR] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
    );
    process.exit(CLI_EXIT_CODE.ERROR);
  });
}
