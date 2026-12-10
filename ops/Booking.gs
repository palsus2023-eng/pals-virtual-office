const OFFICE_TZ = 'America/Los_Angeles';
const HALF_HOUR = 1800000;
const BOOKING_COLUMNS = ['Reference', 'Start (UTC)', 'Stripe session', 'State', 'Amount (cents)', 'Created (UTC)', 'Last checked (UTC)'];

function initializeBookingOffice() {
  if (Session.getEffectiveUser().getEmail() !== 'palsus2023@gmail.com') {
    throw new Error('Run setup from the PALS business account.');
  }
  const properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty('BOOKING_SHEET_ID')) {
    const book = SpreadsheetApp.create('PALS Consultation Bookings');
    book.getSheets()[0].appendRow(BOOKING_COLUMNS);
    book.getSheets()[0].setFrozenRows(1);
    properties.setProperty('BOOKING_SHEET_ID', book.getId());
  }
  if (!properties.getProperty('BOOKING_SECRET')) {
    properties.setProperty('BOOKING_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'reconcileBookings')) {
    ScriptApp.newTrigger('reconcileBookings').timeBased().everyMinutes(5).create();
  }
}

function doPost(event) {
  const properties = PropertiesService.getScriptProperties();
  try {
    const data = JSON.parse(event.postData.contents);
    const secret = properties.getProperty('BOOKING_SECRET');
    if (!secret || typeof data.secret !== 'string' || data.secret.length !== secret.length) {
      return bookingJson_({error: 'Unavailable'});
    }
    const candidate = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, data.secret);
    const expected = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret);
    if (candidate.reduce((difference, byte, index) => difference | (byte ^ expected[index]), 0)) {
      return bookingJson_({error: 'Unavailable'});
    }
    if (!properties.getProperty('STRIPE_BOOKING_KEY')) return bookingJson_({error: 'Unavailable'});
    if (data.action === 'slots') return bookingJson_({slots: bookingSlots_()});
    if (data.action === 'checkout') return bookingJson_(startBooking_(data.start));
    return bookingJson_({error: 'Unknown action'});
  } catch (_) {
    return bookingJson_({error: 'Online booking is temporarily unavailable.'});
  }
}

function bookingJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function bookingSheet_() {
  return SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('BOOKING_SHEET_ID')).getSheets()[0];
}

function bookingSlots_() {
  const now = Date.now();
  const first = Math.ceil((now + 2 * 3600000) / HALF_HOUR) * HALF_HOUR;
  const last = first + 14 * 86400000;
  const calendar = CalendarApp.getDefaultCalendar();
  const busy = calendar.getEvents(new Date(first), new Date(last))
    .map(event => [event.getStartTime().getTime(), event.getEndTime().getTime()]);
  const held = new Set(bookingSheet_().getDataRange().getValues().slice(1)
    .filter(row => ['creating', 'checkout', 'paid', 'booked', 'review'].includes(row[3]))
    .map(row => new Date(row[1]).getTime()));
  const slots = [];
  for (let time = first; time < last && slots.length < 60; time += HALF_HOUR) {
    const date = new Date(time);
    const day = Number(Utilities.formatDate(date, OFFICE_TZ, 'u'));
    const hour = Number(Utilities.formatDate(date, OFFICE_TZ, 'H'));
    if (day <= 5 && hour >= 9 && hour < 17 && !held.has(time) &&
        !busy.some(([start, end]) => start < time + HALF_HOUR && end > time)) slots.push(date.toISOString());
  }
  return slots;
}

function startBooking_(start) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (!bookingSlots_().includes(start)) return {error: 'That time is unavailable. Refresh the appointment times.'};
    const sheet = bookingSheet_();
    const id = Utilities.getUuid().replace(/-/g, '');
    const row = sheet.getLastRow() + 1;
    sheet.appendRow([id, new Date(start), '', 'creating', '', new Date()]);
    SpreadsheetApp.flush();
    const session = createBookingCheckout_(id);
    sheet.getRange(row, 3, 1, 4).setValues([[session.id, 'checkout', '', new Date()]]);
    SpreadsheetApp.flush();
    return {url: session.url};
  } finally {
    lock.releaseLock();
  }
}

function createBookingCheckout_(id) {
  const origin = 'https://pals-virtual-office.onrender.com/';
  return bookingStripe_('checkout/sessions', 'post', {
    mode: 'payment',
    'payment_method_types[0]': 'card',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': '2500',
    'line_items[0][price_data][product_data][name]': 'PALS 30-minute virtual consultation',
    'line_items[0][quantity]': '1',
    'metadata[pals_booking]': id,
    success_url: origin + '?booking=received#booking',
    cancel_url: origin + '#booking'
  }, id);
}

function bookingStripe_(path, method, payload, id) {
  const key = PropertiesService.getScriptProperties().getProperty('STRIPE_BOOKING_KEY');
  const headers = {Authorization: 'Bearer ' + key};
  if (id) headers['Idempotency-Key'] = 'pals-' + id;
  const options = {method, headers, muteHttpExceptions: true};
  if (payload) options.payload = payload;
  const result = UrlFetchApp.fetch('https://api.stripe.com/v1/' + path, options);
  if (result.getResponseCode() >= 300) throw new Error('Stripe request failed.');
  return JSON.parse(result.getContentText());
}

function reconcileBookings() {
  if (!PropertiesService.getScriptProperties().getProperty('STRIPE_BOOKING_KEY')) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const sheet = bookingSheet_();
    const rows = sheet.getDataRange().getValues().slice(1);
    const pending = rows.map((row, index) => ({row, index}))
      .filter(({row}) => ['creating', 'checkout', 'paid'].includes(row[3]))
      .sort((a, b) => Number(a.row[6]) - Number(b.row[6]));
    for (const {row, index} of pending.slice(0, 20)) {
      sheet.getRange(index + 2, 7).setValue(new Date());
      try {
        const [id, start, sessionId, state, , updated] = row;
        if (state === 'creating' && Date.now() - new Date(updated).getTime() > 3600000) {
          sheet.getRange(index + 2, 4).setValue('review');
          continue;
        }
        let session = sessionId
          ? bookingStripe_('checkout/sessions/' + sessionId, 'get')
          : createBookingCheckout_(id);
        if (session.status === 'open' && Date.now() - new Date(updated).getTime() >= 30 * 60000) {
          session = bookingStripe_('checkout/sessions/' + session.id + '/expire', 'post');
        }
        let next = 'checkout';
        let amount = '';
        if (session.status === 'expired') next = 'expired';
        if (session.payment_status === 'paid' && session.status === 'complete') {
          amount = session.amount_total;
          next = session.metadata?.pals_booking === id && session.currency === 'usd' &&
            amount === 2500 && session.customer_details?.email
            ? confirmBooking_(id, new Date(start), session.customer_details.email) : 'review';
        }
        sheet.getRange(index + 2, 3, 1, 4).setValues([[session.id, next, amount, updated]]);
      } catch (_) {
        console.warn('Booking reconciliation will retry row ' + (index + 2));
      }
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function confirmBooking_(id, start, email) {
  const eventId = 'pals' + id;
  let event = Calendar.Events.list('primary', {
    privateExtendedProperty: 'palsBooking=' + id, showDeleted: false
  }).items?.[0];
  if (!event) {
    const end = new Date(start.getTime() + HALF_HOUR);
    if (start.getTime() <= Date.now() || CalendarApp.getDefaultCalendar().getEvents(start, end).length) return 'review';
    event = Calendar.Events.insert({
      id: eventId,
      summary: '30-Min Virtual Consultation',
      visibility: 'private',
      start: {dateTime: start.toISOString()},
      end: {dateTime: end.toISOString()},
      extendedProperties: {private: {palsBooking: id}},
      conferenceData: {createRequest: {requestId: id, conferenceSolutionKey: {type: 'hangoutsMeet'}}}
    }, 'primary', {conferenceDataVersion: 1});
  }
  const meet = event.hangoutLink || event.conferenceData?.entryPoints?.find(entry => entry.entryPointType === 'video')?.uri;
  if (!meet) return event.conferenceData?.createRequest?.status?.statusCode === 'failure' ? 'review' : 'paid';
  if (!event.attendees?.some(attendee => attendee.email.toLowerCase() === email.toLowerCase())) {
    Calendar.Events.patch({attendees: [{email}], guestsCanInviteOthers: false}, 'primary', eventId,
      {conferenceDataVersion: 1, sendUpdates: 'all'});
  }
  return 'booked';
}
