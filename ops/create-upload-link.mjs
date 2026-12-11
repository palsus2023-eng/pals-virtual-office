import {createHmac} from 'node:crypto';

const [folder] = process.argv.slice(2);
const secret = process.env.PALS_PORTAL_SECRET;
if (!/^[-\w]{10,100}$/.test(folder || '') || !secret || secret.length < 32) {
  throw Error('Supply a private Drive folder ID and configure PALS_PORTAL_SECRET in the environment.');
}
const until = Date.now() + 24 * 60 * 60 * 1000;
const payload = Buffer.from(JSON.stringify({folder, until})).toString('base64url');
const signature = createHmac('sha256', secret).update(payload).digest('hex');
const origin = process.env.PUBLIC_ORIGIN || 'https://pals-virtual-office.onrender.com';
console.log(origin + '/portal#access=' + payload + '.' + signature);
