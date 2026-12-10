/**
 * Run previewVirtualOfficeReminders first with the business account after
 * enabling the Google Calendar advanced service. Install only after review.
 * Apps Script time triggers are approximate, so delivery can be several
 * minutes after the 15-minute mark.
 */
const BUSINESS_CALENDAR = 'palsus2023@gmail.com';
const OFFICE_ZONE = 'America/Los_Angeles';
const REMINDER_HANDLER = 'sendVirtualOfficeReminders';
const REMINDER_PREFIX = 'pals-reminder:';
const MINUTE = 60 * 1000;

function previewVirtualOfficeReminders() {
  const now = Date.now();
  const candidates = getReminderCandidates(now, now + 14 * 24 * 60 * MINUTE);
  console.log('Eligible upcoming appointments: ' + candidates.length);
}

function installVirtualOfficeReminderTrigger() {
  if (Session.getEffectiveUser().getEmail().toLowerCase() !== BUSINESS_CALENDAR) {
    throw new Error('Install this trigger from the Virtual Office Gmail account.');
  }
  previewVirtualOfficeReminders();
  MailApp.getRemainingDailyQuota();
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === REMINDER_HANDLER)) {
    ScriptApp.newTrigger(REMINDER_HANDLER).timeBased().everyMinutes(5).create();
  }
}

function sendVirtualOfficeReminders() {
  if (Session.getEffectiveUser().getEmail().toLowerCase() !== BUSINESS_CALENDAR) {
    throw new Error('Unexpected account. No reminder was sent.');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const now = Date.now();
    const properties = PropertiesService.getScriptProperties();
    for (const [key, time] of Object.entries(properties.getProperties())) {
      if (key.startsWith(REMINDER_PREFIX) && Number(time) < now - 30 * 24 * 60 * MINUTE) {
        properties.deleteProperty(key);
      }
    }
    for (const candidate of getReminderCandidates(now, now + 15 * MINUTE)) {
      // Re-read before sending so changes made during the scan are respected.
      const fresh = reminderDetails(Calendar.Events.get(BUSINESS_CALENDAR, candidate.id));
      const minutesRemaining = fresh && (fresh.start - Date.now()) / MINUTE;
      if (!fresh || minutesRemaining <= 0 || minutesRemaining > 15) continue;
      const key = REMINDER_PREFIX + fresh.id + ':' + fresh.start;
      if (properties.getProperty(key)) continue;
      if (MailApp.getRemainingDailyQuota() < 1) throw new Error('Daily reminder mail quota reached.');
      const time = Utilities.formatDate(new Date(fresh.start), OFFICE_ZONE, 'EEEE, MMMM d, h:mm a');
      // Reserve the send first. An ambiguous send failure requires manual review.
      properties.setProperty(key, String(now));
      MailApp.sendEmail({
        to: fresh.recipient,
        subject: 'Google Meet link for your Virtual Office consultation',
        body: 'Hello,\n\nYour Virtual Office consultation is scheduled for ' + time +
          ' Pacific.\n\nJoin on Google Meet: ' + fresh.meet +
          '\n\nParalegal Assistant Law Support LLC'
      });
    }
  } finally {
    lock.releaseLock();
  }
}

function getReminderCandidates(now, until) {
  const candidates = [];
  let token;
  do {
    const page = Calendar.Events.list(BUSINESS_CALENDAR, {
      timeMin: new Date(now).toISOString(), timeMax: new Date(until + 1).toISOString(),
      singleEvents: true, showDeleted: false, maxResults: 250, pageToken: token
    });
    for (const event of (page.items || [])) {
      const details = reminderDetails(event);
      if (details && details.start > now && details.start <= until) candidates.push(details);
    }
    token = page.nextPageToken;
  } while (token);
  return candidates;
}

function reminderDetails(event) {
  const summary = (event.summary || '').replace(/[\u2010-\u2015]/g, '-');
  const officialTitle = /^(?:30-Min Virtual Consultation|The Paralegal Private Consultation)(?:\s*(?:\(|-)|$)/i;
  if (event.status !== 'confirmed' || !officialTitle.test(summary) ||
      /\b(?:QA Test|QA Repeat)\b/i.test(summary) ||
      (event.organizer?.email || '').toLowerCase() !== BUSINESS_CALENDAR) return null;
  const start = Date.parse(event.start?.dateTime);
  const end = Date.parse(event.end?.dateTime);
  if (!Number.isFinite(start) || end - start !== 30 * MINUTE) return null;
  const meet = event.hangoutLink ||
    (event.conferenceData?.entryPoints || []).find(entry => entry.entryPointType === 'video')?.uri;
  if (!/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(meet || '')) return null;
  const attendees = (event.attendees || []).filter(person =>
    person.email && !person.self && !person.organizer && !person.resource &&
    person.email.toLowerCase() !== BUSINESS_CALENDAR);
  if (attendees.length !== 1 || attendees[0].responseStatus === 'declined' ||
      !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(attendees[0].email)) return null;
  const activateAfter = Number(PropertiesService.getScriptProperties().getProperty('PALS_REMINDERS_AFTER') || Date.parse('2026-12-14T17:00:00Z'));
  if (start <= activateAfter) return null;
  return {id: event.id, start, meet, recipient: attendees[0].email};
}
