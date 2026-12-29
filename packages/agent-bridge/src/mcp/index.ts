#!/usr/bin/env node
import crypto from 'node:crypto';
import http from 'node:http';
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
      port = Number.parseInt(argv[++i] ?? '', 10) || 38417;
    } else if (arg === '--data-dir' && argv[i + 1] !== undefined) {
      dataDir = argv[++i];
    } else if (arg === '--allow-system-drive') {
      allowSystemDrive = true;
    }
  }
  return { mode, port, dataDir, allowSystemDrive };
}

export async function runMcpServer(argv: string[] = process.argv.slice(2)): Promise<void> {
  const opts = parseMcpArgs(argv);
  const runtime = await MoraBridgeRuntime.create({
    dataDir: opts.dataDir,
    allowSystemDrive: opts.allowSystemDrive,
  });

  const server = createMoraMcpServer(runtime);

  const shutdown = async () => {
    await server.close().catch(() => {});
    await runtime.close().catch(() => {});
  };

  process.on('SIGINT', () => {
    void shutdown().finally(() => process.exit(CLI_EXIT_CODE.OK));
  });
  process.on('SIGTERM', () => {
    void shutdown().finally(() => process.exit(CLI_EXIT_CODE.OK));
  });

  if (opts.mode === 'stdio') {
    runtime.log(
      'INFO',
      `Starting Mora MCP Server (stdio) device=${runtime.config.deviceId} dataDir=${runtime.dataDir}`,
    );
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  // Optional loopback-only Streamable HTTP mode with mandatory Bearer token
  const bearerToken = crypto.randomBytes(24).toString('hex');
  const httpServer = http.createServer(async (req, res) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${bearerToken}`) {
      res.statusCode = 401;
      res.end('Unauthorized');
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(opts.port, '127.0.0.1', () => {
      runtime.log(
        'INFO',
        `Mora MCP HTTP listening strictly on http://127.0.0.1:${opts.port} Bearer=${bearerToken}`,
      );
      resolve();
    });
  });
}

const isDirectEntry =
  process.argv[1] &&
  (process.argv[1].endsWith('mcp\\index.ts') ||
    process.argv[1].endsWith('mcp/index.ts') ||
    process.argv[1].endsWith('mcp\\index.js') ||
    process.argv[1].endsWith('mcp/index.js'));

if (isDirectEntry) {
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
