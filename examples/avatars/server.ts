import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const origin = new URL(process.env.PORTLESS_URL ?? 'https://avatars.localhost');
const port = Number(process.env.PORT);
if (origin.protocol !== 'https:' || origin.port || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Run pnpm example to start the demo through Portless.');
}
const routes = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8']
];
const files = new Map(
  await Promise.all(
    routes.map(async ([path, file, type]) => {
      const body = await readFile(new URL(`../examples/avatars/${file}`, import.meta.url));
      return [path, { type, body }] as const;
    })
  )
);
const server = createServer((request, response) => {
  if (request.headers.host !== origin.host) {
    response.writeHead(403).end('Use the example URL printed below.');
    return;
  }
  const file = request.method === 'GET' ? files.get(request.url ?? '') : undefined;
  if (!file) {
    response.writeHead(404).end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-store' });
  response.end(file.body);
});
server.listen(port, '127.0.0.1', () => console.log(`Animal avatars: ${origin.origin}`));
process.once('SIGINT', () => server.close());
process.once('SIGTERM', () => server.close());
