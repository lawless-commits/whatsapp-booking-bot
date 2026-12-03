// The booking conversation, with no AI: the client picks numbered options, so nothing is ever misunderstood.
// Pure logic: give it the chat's state and the client's message, get back the new state, the replies to send,
// and a note for the owner. Availability and booking come from `calendar` (see src/calendar-json.js).

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEFAULT_TRIGGERS = ['book', 'booking', 'bookings', 'appointment', 'appt'];
const CANCEL = /^\s*(0|cancel|stop)\s*$/i;
const SESSION_MINUTES = 30;
const MAX_WRONG = 3;

const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const toHHMM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayName = (iso) => DAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const label = (iso) => { const d = new Date(`${iso}T12:00:00Z`); return `${dayName(iso)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const numbered = (items) => items.map((text, i) => `${i + 1}. ${text}`).join('\n');
// The number a reply starts with, so "2 please" or "2, book me in" pick option 2. Not when it's a time or date typed
// out ("10:30", "2pm", "12 noon", "5th", "4 Dec", "3 tomorrow"): reading those as option 10, 2, 12, 5, 4 or 3 would
// book the wrong one. Asking again is always the safe result.
// Whole words only, so "2 for my wedding" still picks 2.
const TIME_OR_DATE = /\b(am|pm|a\.m|p\.m|o.?clock|noon|midday|morning|afternoon|evening|night|tonight|today|tomorrow|week|weekend|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tues?(day)?|wed(nesday)?|thu(rs?)?(day)?|fri(day)?|sat(urday)?|sun(day)?)\b/i;
const pick = (text, count) => {
  const m = text.trim().match(/^(\d+)(\D*)$/);
  // A letter right after the number is a suffix: "2pm", "5th", "2h".
  if (!m || /^[a-z]/i.test(m[2]) || TIME_OR_DATE.test(m[2])) return -1;
  const n = Number(m[1]);
  return n >= 1 && n <= count ? n - 1 : -1;
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Today's date and the minutes since midnight in the business's time zone.
function localNow(now, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** Problems in the settings, as plain sentences ([] if none). A bad value would otherwise fail silently, or with
 *  slot_minutes 0 loop forever and freeze every chat. */
export function checkConfig(config) {
  const problems = [];
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!config.business) problems.push('"business" is missing');
  // An empty list or an empty word would match every message, and the bot would answer every chat.
  if (config.triggers !== undefined && !(Array.isArray(config.triggers) && config.triggers.length && config.triggers.every((t) => typeof t === 'string' && t.trim()))) {
    problems.push('"triggers" needs a list of at least one word, like ["book"], and no empty ones');
  }
  // Without it the bot would use the computer's own zone: on a cloud server often UTC, hours off.
  if (!config.time_zone) problems.push('"time_zone" is missing, e.g. "Africa/Johannesburg"');
  else try { new Intl.DateTimeFormat('en', { timeZone: config.time_zone }); } catch { problems.push(`"time_zone" ${JSON.stringify(config.time_zone)} isn't a time zone, e.g. "Africa/Johannesburg"`); }
  for (const key of ['slot_minutes', 'notice_minutes', 'days_ahead']) {
    const v = config[key];
    if (v !== undefined && !(Number.isInteger(v) && v >= (key === 'slot_minutes' || key === 'days_ahead' ? 1 : 0))) problems.push(`"${key}" must be a whole number${key === 'notice_minutes' ? '' : ' above 0'}`);
  }
  const locations = Object.entries(config.locations ?? {});
  if (!locations.length) problems.push('"locations" is empty');
  for (const [key, loc] of locations) {
    if (!loc.name) problems.push(`location "${key}" has no "name"`);
    if (!loc.hours?.length) problems.push(`location "${key}" has no "hours"`);
    for (const h of loc.hours ?? []) {
      if (!h.days?.length) problems.push(`location "${key}": every hours entry needs "days"`);
      for (const d of h.days ?? []) if (!DAYS.includes(d)) problems.push(`location "${key}": "${d}" isn't a day; write it like "Tuesday"`);
      if (!time.test(h.opens) || !time.test(h.closes) || h.opens >= h.closes) problems.push(`location "${key}": opens "${h.opens}" and closes "${h.closes}" must be times like "08:00", opening first`);
    }
    if (!loc.services?.length) problems.push(`location "${key}" has no "services"`);
    for (const s of loc.services ?? []) if (!s.name || !(Number.isInteger(s.minutes) && s.minutes > 0)) problems.push(`location "${key}": every service needs a "name" and "minutes" above 0`);
  }
  return problems;
}

// Every opening block for that day: a day can be split, e.g. 08:00-12:00 and 13:00-17:00 around lunch.
const hoursOn = (location, iso) => location.hours.filter((h) => h.days.includes(dayName(iso)));

/** Start times on a day: every slot_minutes while the service fits before closing, with notice_minutes' notice,
 *  and free unless the service is allowed to overlap other bookings. */
export async function freeTimes(config, calendar, locationKey, service, iso, now) {
  const location = config.locations[locationKey];
  const blocks = hoursOn(location, iso);
  if (!blocks.length) return [];
  const today = localNow(now, config.time_zone);
  if (iso < today.iso) return [];
  const earliest = iso === today.iso ? today.min + (config.notice_minutes ?? 60) : 0;
  const booked = service.overlap ? [] : await calendar.bookings(locationKey, iso);
  const times = new Set();
  for (const h of blocks) {
    for (let t = toMin(h.opens); t + service.minutes <= toMin(h.closes); t += config.slot_minutes ?? 30) {
      if (t < earliest) continue;
      const clash = booked.some((b) => t < toMin(b.start) + b.minutes && toMin(b.start) < t + service.minutes);
      if (!clash) times.add(toHHMM(t));
    }
  }
  return [...times].sort();
}

async function openDays(config, calendar, locationKey, service, now) {
  const days = [];
  const start = localNow(now, config.time_zone).iso;
  for (let i = 0; i < (config.days_ahead ?? 14) && days.length < 7; i++) {
    const iso = addDays(start, i);
    if ((await freeTimes(config, calendar, locationKey, service, iso, now)).length) days.push(iso);
  }
  return days;
}

/** Runs the functions it's given one after another. Share one across all chats: otherwise two customers taking the
 *  last step together can both pass the "still free?" check before either booking is saved. */
export function oneAtATime() {
  let last = Promise.resolve();
  return (fn) => {
    const run = last.then(fn);
    last = run.catch(() => {});
    return run;
  };
}

/** from = how the owner's notes name the customer; phone = their number for the booking ('' if hidden).
 *  @returns {Promise<{state: object|null, replies: string[], owner?: string}>} */
export async function handle({ state, text, from, phone = '', now, config, calendar }) {
  if (state && now - state.at > SESSION_MINUTES * 60e3) state = null; // an old half-finished booking starts over
  const keys = Object.keys(config.locations);
  const names = keys.map((k) => config.locations[k].name);
  // A whole word in any script: \b only knows a-z, so it would never match Cyrillic, Arabic, Greek…
  const trigger = new RegExp(`(?<![\\p{L}\\p{N}])(${(config.triggers ?? DEFAULT_TRIGGERS).map((t) => escapeRe(t.trim())).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  // "Hi again, can I book…" partway through starts over. Not when it answers the question: at the name step
  // ("Booking for Thandi"), or when it starts with a number ("2, book me in").
  if (state && state.step !== 'name' && !/^\s*\d/.test(text) && trigger.test(text)) state = null;

  const done = (replies, owner) => ({ state: null, replies, owner });
  const ask = (step, extra, replies) => ({ state: { ...state, ...extra, step, at: +now, wrong: 0 }, replies });
  const again = (replies) => {
    const wrong = (state.wrong ?? 0) + 1;
    if (wrong >= MAX_WRONG) {
      return done([`Sorry, I couldn’t follow that. Someone from ${config.business} will message you to help with your booking.`],
        `${from} tried to book but got stuck at "${state.step}". Please message them.`);
    }
    return { state: { ...state, wrong, at: +now }, replies };
  };
  const services = (key) => numbered(config.locations[key].services.map((s) => s.name));
  const askService = (key, intro) => ask('service', { location: key }, [`${intro}What would you like?\n${services(key)}\n\nReply with a number (0 to stop at any time).`]);

  if (!state) {
    if (!trigger.test(text)) return { state: null, replies: [] };
    state = {};
    const hi = `Hi! 👋 Let’s get you booked at ${config.business}.\n\n`;
    // One location: skip straight to the services.
    if (keys.length === 1) return askService(keys[0], hi);
    return ask('location', {}, [`${hi}Which ${config.location_word ?? 'location'}?\n${numbered(names)}\n\nReply with a number (0 to stop at any time).`]);
  }
  if (CANCEL.test(text)) return done(['No problem, nothing was booked. Message us any time to book.']);

  const location = config.locations[state.location];
  const service = location?.services[state.service];

  switch (state.step) {
    case 'location': {
      const i = pick(text, keys.length);
      if (i < 0) return again([`Please reply with a number:\n${numbered(names)}`]);
      return askService(keys[i], `${names[i]}. `);
    }
    case 'service': {
      const i = pick(text, location.services.length);
      if (i < 0) return again([`Please reply with a number:\n${services(state.location)}`]);
      const chosen = location.services[i];
      const days = await openDays(config, calendar, state.location, chosen, now);
      if (!days.length) return done([`Sorry, there are no open times for ${chosen.name} soon. Someone from ${config.business} will message you.`],
        `${from} wants ${chosen.name} at ${location.name}, but there are no open times.`);
      return ask('day', { service: i, days }, [`${chosen.name}. Which day?\n${numbered(days.map(label))}`]);
    }
    case 'day': {
      const i = pick(text, state.days.length);
      if (i < 0) return again([`Please reply with a number:\n${numbered(state.days.map(label))}`]);
      const times = await freeTimes(config, calendar, state.location, service, state.days[i], now);
      if (!times.length) {
        // Not the customer's mistake: drop the full day and ask again without counting a wrong answer.
        const days = state.days.filter((d) => d !== state.days[i]);
        if (!days.length) return done([`Sorry, ${location.name} has just filled up. Message “book” to try again later.`]);
        return ask('day', { days }, [`Sorry, ${label(state.days[i])} has just filled up. Please pick another day:\n${numbered(days.map(label))}`]);
      }
      return ask('time', { day: state.days[i], times }, [`${label(state.days[i])}. What time?\n${numbered(times)}`]);
    }
    case 'time': {
      const i = pick(text, state.times.length);
      if (i < 0) return again([`Please reply with a number:\n${numbered(state.times)}`]);
      return ask('name', { time: state.times[i] }, ['Last step: what name should we book under?']);
    }
    case 'name': {
      const name = text.trim().replace(/\s+/g, ' ');
      if (name.length < 2 || name.length > 60 || /^\d+$/.test(name)) return again(['Please type the name for the booking.']);
      // Check again just before booking: someone else may have taken the time while this client was choosing.
      const still = await freeTimes(config, calendar, state.location, service, state.day, now);
      if (!still.includes(state.time)) {
        const times = still;
        if (!times.length) return done([`Sorry, ${label(state.day)} has just filled up. Message “book” to pick another day.`]);
        return ask('time', { times }, [`Sorry, ${state.time} was just booked by someone else. Can you come at another time?\n${numbered(times)}`]);
      }
      await calendar.book({ location: state.location, service: service.name, minutes: service.minutes, date: state.day, start: state.time, name, phone });
      const where = keys.length > 1 ? ` ${location.name}` : '';
      const change = location.phone ? `To change or cancel, call ${location.phone}.` : 'To change or cancel, just message us.';
      return done([`You’re booked! ✅\n\n${service.name} at ${config.business}${where}\n${label(state.day)} at ${state.time}\nName: ${name}\n\n${change}`],
        `New booking: ${name} (${from}), ${service.name} at ${location.name}, ${label(state.day)} ${state.time}.`);
    }
    default:
      return done([]);
  }
}
