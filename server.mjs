import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';

const homepage = await readFile(new URL('./index.html', import.meta.url));
const routes = new Map([
  ['/', ['text/html; charset=utf-8', homepage]],
  ['/healthz', ['text/plain; charset=utf-8', 'ok']],
]);

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, {Allow: 'GET, HEAD'}).end();
    return;
  }
  const pathname = request.url.split('?')[0];
  const route = routes.get(pathname);
  if (!route) {
    response.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'}).end('Not found');
    return;
  }
  const [type, body] = route;
  response.writeHead(200, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' https://sites.google.com https://*.googleusercontent.com"
  });
  response.end(request.method === 'HEAD' ? undefined : body);
});

server.listen(Number(process.env.PORT || 10000), '0.0.0.0');
