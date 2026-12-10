import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';

const homepage = await readFile(new URL('./index.html', import.meta.url));
const routes = new Map([
  ['/', ['text/html; charset=utf-8', homepage]],
  ['/healthz', ['text/plain; charset=utf-8', 'ok']],
]);

const bookingUrl = process.env.PALS_BOOKING_URL;
const bookingSecret = process.env.PALS_BOOKING_SECRET;
const bookingEnabled = Boolean(bookingUrl && bookingSecret);
const origin = 'https://pals-virtual-office.onrender.com';

function respondJson(response, status, data) {
  response.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  response.end(JSON.stringify(data));
}

async function bookingApi(request, response, pathname) {
  if (!bookingEnabled) return respondJson(response, 503, {error: 'Online booking is unavailable.'});
  const checkout = pathname === '/api/booking/checkout';
  if (request.method !== (checkout ? 'POST' : 'GET')) {
    return respondJson(response, 405, {error: 'Method not allowed.'});
  }
  let start;
  if (checkout) {
    if (request.headers.origin !== origin) return respondJson(response, 403, {error: 'Invalid origin.'});
    let raw = '';
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > 512) return respondJson(response, 413, {error: 'Request too large.'});
    }
    try {
      start = JSON.parse(raw)?.start;
    } catch {
      return respondJson(response, 400, {error: 'Invalid appointment time.'});
    }
    if (typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(start)) {
      return respondJson(response, 400, {error: 'Invalid appointment time.'});
    }
  }
  const upstream = await fetch(bookingUrl, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({action: checkout ? 'checkout' : 'slots', start, secret: bookingSecret}),
    signal: AbortSignal.timeout(25000)
  });
  if (!upstream.ok) throw new Error('Booking backend unavailable');
  const data = await upstream.json();
  if (data.url && new URL(data.url).origin !== 'https://checkout.stripe.com') {
    throw new Error('Unexpected checkout origin');
  }
  respondJson(response, data.error ? 503 : 200, data);
}

const server = createServer((request, response) => {
  const pathname = request.url.split('?')[0];
  if (pathname === '/api/booking/slots' || pathname === '/api/booking/checkout') {
    bookingApi(request, response, pathname).catch(() => {
      if (!response.headersSent) respondJson(response, 503, {error: 'Online booking is unavailable.'});
    });
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, {Allow: 'GET, HEAD'}).end();
    return;
  }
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
    'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' https://sites.google.com https://*.googleusercontent.com"
  });
  response.end(request.method === 'HEAD' ? undefined :
    pathname === '/' && bookingEnabled ? body.toString().replace('data-booking-disabled', 'data-booking-enabled') : body);
});

server.listen(Number(process.env.PORT || 10000), '0.0.0.0');
