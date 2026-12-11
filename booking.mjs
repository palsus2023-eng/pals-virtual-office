import {createHash} from 'node:crypto';

const officeZone = 'America/Los_Angeles';
const calendar = 'https://www.googleapis.com/calendar/v3';
const halfHour = 30 * 60 * 1000;
const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: officeZone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23'
});
const displayTime = new Intl.DateTimeFormat('en-US', {
  timeZone: officeZone, dateStyle: 'full', timeStyle: 'short'
});
const digest = value => createHash('sha256').update(value).digest('hex');

export function googleConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN && process.env.GOOGLE_CALENDAR_ID);
}

export async function googleToken() {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: 'refresh_token', client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: process.env.GOOGLE_REFRESH_TOKEN
    })
  });
  if (!response.ok) throw Error('Google authorization failed');
  return (await response.json()).access_token;
}

async function request(token, path, options = {}) {
  const response = await fetch(calendar + path, {
    method: options.method, body: options.body && JSON.stringify(options.body),
    headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
    signal: AbortSignal.timeout(8000)
  });
  if (options.conflict && response.status === 409) return null;
  if (!response.ok) throw Error('Calendar request failed: ' + response.status);
  return response.json();
}

export async function availability(token, start, end) {
  const id = process.env.GOOGLE_CALENDAR_ID;
  const result = await request(token, '/freeBusy', {
    method: 'POST', body: {timeMin: new Date(start).toISOString(),
      timeMax: new Date(end).toISOString(), items: [{id}]}
  });
  const calendarResult = result.calendars?.[id];
  if (!Array.isArray(calendarResult?.busy) || calendarResult.errors?.length) {
    throw Error('Calendar availability unavailable');
  }
  return calendarResult.busy;
}

export function officeSlot(start) {
  const parts = Object.fromEntries(formatter.formatToParts(start).map(part => [part.type, part.value]));
  return !['Sat', 'Sun'].includes(parts.weekday) && Number(parts.hour) >= 9 &&
    Number(parts.hour) < 17 && start % halfHour === 0;
}

function describe(event) {
  const meet = event.hangoutLink || event.conferenceData?.entryPoints?.find(point => point.entryPointType === 'video')?.uri;
  return {time: displayTime.format(Date.parse(event.start.dateTime)) + ' Pacific',
    meet: /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(meet || '')};
}

let bookingQueue = Promise.resolve();

export function bookPaidSession(session) {
  const operation = bookingQueue.then(() => book(session));
  bookingQueue = operation.catch(() => {});
  return operation;
}

async function book(session) {
  const token = await googleToken();
  const events = '/calendars/' + encodeURIComponent(process.env.GOOGLE_CALENDAR_ID) + '/events';
  const reference = digest(session.id);
  const query = new URLSearchParams({privateExtendedProperty: 'palsCheckout=' + reference});
  const existing = (await request(token, events + '?' + query)).items?.[0];
  if (existing) return describe(existing);

  const first = Math.ceil((Date.now() + 60 * 60 * 1000) / halfHour) * halfHour;
  const end = first + 14 * 24 * 60 * 60 * 1000;
  const busy = await availability(token, first, end);
  for (let start = first; start < end; start += halfHour) {
    const finish = start + halfHour;
    if (!officeSlot(start) || busy.some(item => Date.parse(item.start) < finish &&
      Date.parse(item.end) > start)) continue;
    const id = digest('pals-consultation-slot:' + start);
    const event = await request(token, events + '?conferenceDataVersion=1&sendUpdates=all', {
      method: 'POST', conflict: true,
      body: {
        id, summary: '30-Min Virtual Consultation', visibility: 'private',
        start: {dateTime: new Date(start).toISOString(), timeZone: officeZone},
        end: {dateTime: new Date(finish).toISOString(), timeZone: officeZone},
        attendees: [{email: session.customer_details.email}],
        guestsCanInviteOthers: false, guestsCanSeeOtherGuests: false,
        extendedProperties: {private: {palsCheckout: reference}},
        conferenceData: {createRequest: {requestId: reference,
          conferenceSolutionKey: {type: 'hangoutsMeet'}}}
      }
    });
    if (event) return describe(event);
    const occupying = await request(token, events + '/' + id);
    if (occupying.extendedProperties?.private?.palsCheckout === reference) return describe(occupying);
  }
  return null;
}
