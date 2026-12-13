import { createServer } from 'node:http';
import { readFile, rename, writeFile, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { defaultViewports, parseSettings, type WorkspaceSettings } from './settings.ts';
import { createTargetProxy, workspacePath, type TargetProxy } from './proxy.ts';

export interface HarnessOptions {
  url?: string;
  configPath: string;
  port?: number;
  /** Listen on a free port instead when `port` is taken. */
  portFallback?: boolean;
  /** Serve at http://localhost:<port>, listening on 127.0.0.1 and ::1. Ignored with publicOrigin. */
  localhost?: boolean;
  publicOrigin?: string;
  /** Serve the workspace under /__ui-harness/ and forward every other path to the target origin. */
  sameOrigin?: boolean;
  /** Same-origin mode only: rewrite X-Frame-Options and CSP frame-ancestors from the target to allow this origin. */
  allowFraming?: boolean;
}

export interface Harness {
  server: Server;
  origin: string;
  listenOrigin: string;
  /** URL that opens the workspace: the origin, or the origin plus /__ui-harness/ in same-origin mode. */
  workspaceUrl: string;
  /** Settings save token, also returned by api/workspace; identifies this instance. */
  token: string;
  close(): Promise<void>;
}

/** Stable per settings file, so a project keeps its workspace URL across launches. */
export function preferredPort(configPath: string): number {
  return 41000 + (parseInt(createHash('sha256').update(configPath).digest('hex').slice(0, 8), 16) % 8000);
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) =>
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    })
  );
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const files = new Map<string, readonly [string, string]>([
  ['/', ['../web/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['./browser.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['../web/style.css', 'text/css; charset=utf-8']],
  ['/settings.js', ['./settings.js', 'text/javascript; charset=utf-8']]
]);

export async function startHarness({
  url,
  configPath,
  port = 0,
  portFallback = false,
  localhost = false,
  publicOrigin,
  sameOrigin = false,
  allowFraming = false
}: HarnessOptions): Promise<Harness> {
  if (allowFraming && !sameOrigin) throw new Error('Rewriting framing headers requires same-origin mode.');
  if (publicOrigin !== undefined) {
    const parsed = new URL(publicOrigin);
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error('Public origin must be an HTTP or HTTPS origin without a path or credentials.');
    }
    publicOrigin = parsed.origin;
  }
  let saved: WorkspaceSettings | undefined;
  try {
    saved = parseSettings(JSON.parse(await readFile(configPath, 'utf8')));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new Error(`Cannot read ${configPath}: ${errorMessage(error)}`, { cause: error });
    }
  }
  let settings = parseSettings({
    version: 1,
    viewports: defaultViewports,
    scale: 'fit',
    ...saved,
    ...(url ? { url } : {})
  });
  const catalog: unknown = JSON.parse(
    await readFile(new URL('../data/chromium-viewports.json', import.meta.url), 'utf8')
  );
  const token = randomUUID();
  let saveQueue = Promise.resolve();
  let origin: string;
  // The proxied target is fixed at startup; previews of other origins load directly.
  const proxy: TargetProxy | undefined = sameOrigin
    ? createTargetProxy(new URL(new URL(settings.url).origin), () => origin, allowFraming)
    : undefined;
  const proxyOrigin = proxy ? new URL(settings.url).origin : null;
  const base = proxy ? workspacePath : '';

  const handleRequest: RequestListener = async (request, response) => {
    if (request.headers.host !== new URL(origin).host) {
      response.writeHead(403, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({ error: 'Use the workspace URL printed by the CLI.' }));
    }
    let pathname = new URL(request.url ?? '/', origin).pathname;
    if (proxy) {
      if (pathname === base) {
        response.writeHead(308, { Location: `${base}/` });
        return response.end();
      }
      if (!pathname.startsWith(`${base}/`)) return proxy.web(request, response);
      pathname = pathname.slice(base.length);
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src http: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    );
    const send = (status: number, body: Record<string, unknown> | Buffer, type = 'application/json') => {
      response.writeHead(status, { 'Content-Type': type });
      response.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (request.method === 'GET' && pathname === '/api/workspace') {
        return send(200, { settings, catalog, token, configPath, proxyOrigin });
      }
      if (request.method === 'POST' && pathname === '/api/settings') {
        if (request.headers.origin !== origin || request.headers['x-harness-token'] !== token) {
          return send(403, { error: 'Save settings from the workspace tab.' });
        }
        let body = '';
        for await (const chunk of request) {
          body += chunk;
          if (body.length > 32768) return send(413, { error: 'Configuration is too large.' });
        }
        let next: WorkspaceSettings;
        try {
          next = parseSettings(JSON.parse(body));
        } catch (error) {
          return send(400, { error: errorMessage(error) });
        }
        const persist = async () => {
          const temporary = `${configPath}.${randomUUID()}.tmp`;
          try {
            await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
            await rename(temporary, configPath);
            settings = next;
          } finally {
            await rm(temporary, { force: true });
          }
        };
        const saving = saveQueue.then(persist);
        saveQueue = saving.catch(() => {});
        await saving;
        return send(200, { settings });
      }
      const asset = files.get(pathname);
      if (request.method === 'GET' && asset) {
        const [file, type] = asset;
        return send(200, await readFile(new URL(file, import.meta.url)), type);
      }
      return send(404, { error: 'Not found.' });
    } catch (error) {
      return send(500, { error: errorMessage(error) });
    }
  };
  const upgraded = new Set<Duplex>();
  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = new URL(request.url ?? '/', origin).pathname;
    if (!proxy || request.headers.host !== new URL(origin).host || pathname === base || pathname.startsWith(`${base}/`))
      return socket.destroy();
    upgraded.add(socket);
    socket.once('close', () => upgraded.delete(socket));
    proxy.upgrade(request, socket, head);
  };
  const create = () => createServer(handleRequest).on('upgrade', handleUpgrade);
  const server = create();
  const servers = [server];
  const serveLocalhost = localhost && publicOrigin === undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      await listen(server, port, '127.0.0.1');
    } catch (error) {
      if (!portFallback || port === 0 || errorCode(error) !== 'EADDRINUSE') {
        throw error;
      }
      port = 0;
      await listen(server, port, '127.0.0.1');
    }
    if (!serveLocalhost) {
      break;
    }
    const ipv6 = create();
    try {
      await listen(ipv6, (server.address() as AddressInfo).port, '::1');
      servers.push(ipv6);
      break;
    } catch (error) {
      if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(errorCode(error) ?? '')) {
        break;
      }
      await closeServer(server);
      // A port free on 127.0.0.1 can still be taken on ::1.
      if (!portFallback || errorCode(error) !== 'EADDRINUSE' || attempt === 4) {
        throw error;
      }
      port = 0;
    }
  }
  const listeningPort = (server.address() as AddressInfo).port;
  const listenOrigin = new URL(`http://127.0.0.1:${listeningPort}`).origin;
  origin = publicOrigin ?? (serveLocalhost ? `http://localhost:${listeningPort}` : listenOrigin);
  return {
    server,
    origin,
    listenOrigin,
    token,
    workspaceUrl: proxy ? `${origin}${base}/` : origin,
    close: async () => {
      await saveQueue;
      for (const socket of upgraded) {
        socket.destroy();
      }
      await Promise.all(servers.map(closeServer));
    }
  };
}
