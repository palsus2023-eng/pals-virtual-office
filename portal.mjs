import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {googleConfigured, googleToken} from './booking.mjs';

const portal = await readFile(new URL('./portal.html', import.meta.url));
const maximum = 5 * 1024 * 1024;

export function portalConfigured() {
  return Boolean(process.env.PALS_PORTAL_SECRET?.length >= 32 && googleConfigured());
}

function clientFolder(authorization) {
  const match = /^Bearer ([-\w]+)\.([0-9a-f]{64})$/.exec(authorization || '');
  if (!match) return null;
  const [, payload, signature] = match;
  const expected = createHmac('sha256', process.env.PALS_PORTAL_SECRET).update(payload).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null;
  try {
    const {folder, until} = JSON.parse(Buffer.from(payload, 'base64url'));
    return /^[-\w]{10,100}$/.test(folder || '') && Number.isSafeInteger(until) && until > Date.now() ? folder : null;
  } catch {
    return null;
  }
}

export async function handlePortal({req, res, path, origin, json, html, body}) {
  if (!portalConfigured()) return json(res, 503, {error: 'Client uploads are currently unavailable'});
  if (req.method === 'GET' && path === '/portal') return html(res, portal);
  if (req.method !== 'POST' || path !== '/api/portal/upload') return json(res, 404, {error: 'Not found'});
  if (req.headers.origin !== origin) return json(res, 403, {error: 'Invalid origin'});
  const folder = clientFolder(req.headers.authorization);
  if (!folder) return json(res, 401, {error: 'Your upload link is invalid or expired'});
  const size = Number(req.headers['content-length']);
  if (req.headers['content-type'] !== 'application/pdf' || !Number.isSafeInteger(size) || size < 5 || size > maximum) {
    return json(res, 415, {error: 'Choose a PDF file up to 5 MB'});
  }
  const file = await body(req, maximum);
  if (file.subarray(0, 5).toString() !== '%PDF-' || !file.subarray(-1024).includes('%%EOF')) {
    return json(res, 415, {error: 'The file is not a valid PDF'});
  }
  const name = String(req.headers['x-document-name'] || 'document.pdf').replace(/[^a-zA-Z0-9_. -]/g, '_').slice(0, 100);
  const token = await googleToken();
  const boundary = randomBytes(24).toString('hex');
  const envelope = Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({name, parents: [folder], mimeType: 'application/pdf'}) +
    '\r\n--' + boundary + '\r\nContent-Type: application/pdf\r\n\r\n');
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary},
    body: Buffer.concat([envelope, file, Buffer.from('\r\n--' + boundary + '--\r\n')]),
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw Error('Drive upload failed: ' + response.status);
  return json(res, 201, {uploaded: true});
}
