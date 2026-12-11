import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createHmac, timingSafeEqual} from 'node:crypto';
import {availability, bookPaidSession, googleConfigured, googleToken} from './booking.mjs';
import {portalConfigured, handlePortal} from './portal.mjs';

const homepage = await readFile(new URL('./index.html', import.meta.url));
const receiptPage = await readFile(new URL('./receipt.html', import.meta.url));
const origin = process.env.PUBLIC_ORIGIN || 'https://pals-virtual-office.onrender.com';
const config = () => ({
  booking: Boolean(process.env.PALS_AUTOMATION_ENABLED === 'true' &&
    process.env.STRIPE_SECRET_KEY && process.env.STRIPE_CONSULTATION_PRICE_ID &&
    process.env.STRIPE_WEBHOOK_SECRET && googleConfigured()),
  storage: portalConfigured()
});
const headers = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' https://sites.google.com https://*.googleusercontent.com"
};
function json(res, status, data) {
  res.writeHead(status, {...headers, 'Content-Type': 'application/json'}).end(JSON.stringify(data));
}
function html(res, page, head = false) {
  res.writeHead(200, {...headers, 'Content-Type': 'text/html; charset=utf-8'}).end(head ? undefined : page);
}
async function stripe(path, params) {
  const response = await fetch('https://api.stripe.com/v1/' + path, {
    method: params ? 'POST' : 'GET', headers: {Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY},
    body: params && new URLSearchParams(params), signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw Error('Stripe request failed: ' + response.status);
  return response.json();
}
async function body(req, maximum) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maximum) throw Error('Request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function verifyWebhook(payload, header = '') {
  const fields = header.split(',').map(field => field.trim().split('='));
  const timestamp = fields.find(([key]) => key === 't')?.[1];
  if (!/^\d+$/.test(timestamp || '') || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(timestamp + '.').update(payload).digest();
  return fields.some(([key, value]) => key === 'v1' && /^[0-9a-f]{64}$/.test(value || '') &&
    timingSafeEqual(expected, Buffer.from(value, 'hex')));
}
async function paidSession(id) {
  if (!/^cs_(?:test|live)_[a-zA-Z0-9]+$/.test(id || '')) return null;
  const session = await stripe('checkout/sessions/' + id + '?expand[]=line_items');
  const items = session.line_items?.data;
  const email = session.customer_details?.email;
  return session.mode === 'payment' && session.status === 'complete' && session.payment_status === 'paid' &&
    session.amount_total === 2500 && session.currency === 'usd' &&
    session.metadata?.pals_consultation === '1' && items?.length === 1 && items[0].quantity === 1 &&
    items[0].price?.id === process.env.STRIPE_CONSULTATION_PRICE_ID &&
    /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email || '') ? session : null;
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    const path = url.pathname;
    const settings = config();
    if (req.method === 'GET' && path === '/api/status') {
      return json(res, 200, {...settings, payment: settings.booking, mode: settings.booking ? 'automated booking' : 'manual booking'});
    }
    if (req.method === 'GET' && path === '/healthz') return json(res, 200, {ok: true});
    if (path === '/portal' || path.startsWith('/api/portal/')) {
      return await handlePortal({req, res, path, origin, json, html, body});
    }
    if (req.method === 'GET' && path === '/receipt') return html(res, receiptPage);
    if (req.method === 'POST' && path === '/api/stripe/webhook') {
      if (!settings.booking) return json(res, 503, {error: 'Booking unavailable'});
      const payload = await body(req, 256 * 1024);
      if (!verifyWebhook(payload, req.headers['stripe-signature'])) return json(res, 400, {error: 'Invalid signature'});
      const event = JSON.parse(payload);
      if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) &&
        event.data?.object?.metadata?.pals_consultation === '1') {
        const session = await paidSession(event.data.object.id);
        if (session && !await bookPaidSession(session)) return json(res, 503, {error: 'No available appointments'});
      }
      return json(res, 200, {received: true});
    }
    if (req.method === 'POST' && ['/api/checkout', '/api/booking'].includes(path)) {
      if (req.headers.origin !== origin) return json(res, 403, {error: 'Invalid origin'});
      if (!settings.booking) return json(res, 503, {error: 'Automated booking is unavailable'});
      if (path === '/api/booking') {
        const {sessionId} = JSON.parse(await body(req, 4096));
        const session = await paidSession(sessionId);
        if (!session) return json(res, 409, {error: 'Payment verification is pending'});
        const booking = await bookPaidSession(session);
        return booking ? json(res, 200, booking) : json(res, 503, {error: 'No available appointments'});
      }
      const now = Date.now();
      await availability(await googleToken(), now, now + 3600000);
      const price = await stripe('prices/' + encodeURIComponent(process.env.STRIPE_CONSULTATION_PRICE_ID));
      if (price.unit_amount !== 2500 || price.currency !== 'usd' || !price.active || price.type !== 'one_time') {
        return json(res, 503, {error: 'Consultation price configuration invalid'});
      }
      const session = await stripe('checkout/sessions', {
        mode: 'payment', 'payment_method_types[0]': 'card', 'metadata[pals_consultation]': '1',
        'line_items[0][price]': price.id, 'line_items[0][quantity]': '1',
        success_url: origin + '/receipt?session_id={CHECKOUT_SESSION_ID}', cancel_url: origin + '/?payment=cancelled'
      });
      return json(res, 200, {url: session.url});
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/') return html(res, homepage, req.method === 'HEAD');
    return json(res, 404, {error: 'Not found'});
  } catch (error) {
    console.error('Virtual office request failed', error instanceof SyntaxError ? 'invalid request data' : error.message);
    if (!res.headersSent) return json(res, 502, {error: 'Service temporarily unavailable'});
    res.end();
  }
}).listen(Number(process.env.PORT || 10000), '0.0.0.0');
