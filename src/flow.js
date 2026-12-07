import { randomUUID } from 'node:crypto';
import { understand } from './understand.js';

// The booking conversation, with no AI: typed details are understood by plain rules (src/understand.js) and
// everything missing or unclear is a numbered question, so nothing is ever guessed. Pure logic: give it the chat's state and the client's message, get back the new state, the replies to send,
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
export const label = (iso) => { const d = new Date(`${iso}T12:00:00Z`); return `${dayName(iso)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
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
export function localNow(now, timeZone) {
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
  if (config.summary_time !== undefined && config.summary_time !== null && !time.test(config.summary_time)) {
    problems.push('"summary_time" must be a time like "07:00", or null for no morning summary');
  }
  if (config.faq !== undefined && !(Array.isArray(config.faq) && config.faq.every((f) => typeof f?.answer === 'string' && f.answer.trim()
    && Array.isArray(f.keywords) && f.keywords.length && f.keywords.every((k) => typeof k === 'string' && k.trim())))) {
    problems.push('"faq" must be a list like [{ "keywords": ["parking"], "answer": "Free parking outside." }]');
  }
  if (config.reminder_hours !== undefined && !(Array.isArray(config.reminder_hours) && config.reminder_hours.every((h) => Number.isFinite(h) && h > 0))) {
    problems.push('"reminder_hours" must be a list of hours before a visit, like [24, 2]');
  }
  const q = config.quiet_hours;
  if (q !== undefined && !(time.test(q?.from) && time.test(q?.to))) problems.push('"quiet_hours" needs "from" and "to" times like "20:00" and "07:00"');
  const locations = Object.entries(config.locations ?? {});
  if (!locations.length) problems.push('"locations" is empty');
  const aliasesOk = (a) => a === undefined || (Array.isArray(a) && a.every((x) => typeof x === 'string' && x.trim()));
  for (const [key, loc] of locations) {
    if (!loc.name) problems.push(`location "${key}" has no "name"`);
    if (!aliasesOk(loc.aliases)) problems.push(`location "${key}": "aliases" must be a list of words, like ["town"]`);
    if (loc.address !== undefined && !(typeof loc.address === 'string' && loc.address.trim())) problems.push(`location "${key}": "address" must be text`);
    if (!loc.hours?.length) problems.push(`location "${key}" has no "hours"`);
    for (const h of loc.hours ?? []) {
      if (!h.days?.length) problems.push(`location "${key}": every hours entry needs "days"`);
      for (const d of h.days ?? []) if (!DAYS.includes(d)) problems.push(`location "${key}": "${d}" isn't a day; write it like "Tuesday"`);
      if (!time.test(h.opens) || !time.test(h.closes) || h.opens >= h.closes) problems.push(`location "${key}": opens "${h.opens}" and closes "${h.closes}" must be times like "08:00", opening first`);
    }
    if (!loc.services?.length) problems.push(`location "${key}" has no "services"`);
    for (const s of loc.services ?? []) {
      if (!s.name || !(Number.isInteger(s.minutes) && s.minutes > 0)) problems.push(`location "${key}": every service needs a "name" and "minutes" above 0`);
      if (!aliasesOk(s.aliases)) problems.push(`location "${key}": "aliases" of "${s.name}" must be a list of words, like ["color"]`);
    }
  }
  return problems;
}

// Every opening block for that day: a day can be split, e.g. 08:00-12:00 and 13:00-17:00 around lunch.
/** The UTC moment of a local date and time in the business's time zone. */
export function moment(date, time, timeZone) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const shown = localNow(new Date(guess), timeZone); // what the clock there says at that UTC moment
  return guess - ((Date.parse(`${shown.iso}T00:00:00Z`) + shown.min * 60e3) - guess);
}

export const hoursOn = (location, iso) => location.hours.filter((h) => h.days.includes(dayName(iso)));

/** Start times on a day: every slot_minutes while the service fits before closing, with notice_minutes' notice,
 *  and free unless the service is allowed to overlap other bookings. */
export async function freeTimes(config, calendar, locationKey, service, iso, now, ignore) {
  const location = config.locations[locationKey];
  const blocks = hoursOn(location, iso);
  if (!blocks.length) return [];
  const today = localNow(now, config.time_zone);
  if (iso < today.iso) return [];
  const earliest = iso === today.iso ? today.min + (config.notice_minutes ?? 60) : 0;
  // ignore: the booking being moved, so it doesn't block a nearby new time.
  const booked = service.overlap ? [] : (await calendar.bookings(locationKey, iso)).filter((b) => !ignore || b.id !== ignore);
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

async function openDays(config, calendar, locationKey, service, now, ignore) {
  const days = [];
  const start = localNow(now, config.time_zone).iso;
  for (let i = 0; i < (config.days_ahead ?? 14) && days.length < 7; i++) {
    const iso = addDays(start, i);
    if ((await freeTimes(config, calendar, locationKey, service, iso, now, ignore)).length) days.push(iso);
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

const HINT = '\n\nReply with a number (0 to stop at any time).';
// Only yes-words (one or several: "yes book it please") or only no-words. "ok but can we make it 11:30?" has other
// words, so it's a change request, not a yes, and is asked again. Checked word by word: a repeating regex here took
// seconds on a long "ok ok ok … but" and every chat waits in the same queue.
const YES_WORDS = new Set(['1', 'yes', 'yep', 'ja', 'yebo', 'confirm', 'ok', 'okay', 'please', 'asseblief', 'bookit']);
const NO_WORDS = new Set(['2', 'no', 'nope', 'nee', 'change', 'startagain']);
const onlyWords = (set) => (text) => {
  const words = text.toLowerCase().replace(/book it/g, 'bookit').replace(/start again/g, 'startagain').split(/[\s,.!]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => set.has(w));
};
const isYes = onlyWords(YES_WORDS);
const isNo = onlyWords(NO_WORDS);
const CANCEL_WORDS = /\b(cancel|cancellation|kanselleer)\b/i;
// "change" alone or about a booking ("change my booking", "change the time"), never "change my look": salons hear that a lot.
const MOVE_WORDS = /\b(reschedule|verander|skuif)\b|\b(change|move)\s+(?:my\s+|the\s+|our\s+)?(booking|appointment|appt|time|date|day)\b|^\s*(change|move)\s*[.!?]*\s*$/i;
// Built-in questions, answered from the settings. Phrases, not single words: "can you open the gate" isn't about hours.
const HOURS_Q = /\b(are|is)\s+(you|u|it|the salon)\s+(open|closed)\b|\bopen(ing)?\s+(hours|times|on|today|tomorrow|now)\b|\b(when|what time)\W+(?:\w+\W+){0,4}?(open|close|closing)\b|\b(trading|opening)\s+hours\b|\b(is|are)\s+julle\s+(oop|toe)\b|\bhoe laat\b\W+(?:\w+\W+){0,4}?(oop|toe)\b/i;
const ADDRESS_Q = /\b(address|adres|directions|where are you|where is the salon|waar is julle)\b/i;
const keyword = (words) => new RegExp(`(?<![\\p{L}\\p{N}])(${words.map((w) => escapeRe(w.trim())).join('|')})(?![\\p{L}\\p{N}])`, 'iu');

/** The answer to a common question, or undefined: opening hours and addresses from the settings, then the owner's
 *  own Q&As (keywords -> answer). Only a match gets an answer; everything else is left for the owner. */
export function faqAnswer(text, config) {
  const answers = [];
  const locs = Object.values(config.locations);
  if (HOURS_Q.test(text)) {
    const lines = locs.map((l) => `${l.name}: ${l.hours.map((h) => `${h.days.join(', ')} ${h.opens} to ${h.closes}`).join(' · ')}`);
    answers.push(`Our opening hours:\n${lines.join('\n')}\nWe’re closed on the other days.`);
  }
  const placed = locs.filter((l) => l.address);
  if (placed.length && ADDRESS_Q.test(text)) {
    answers.push(`Where to find us:\n${placed.map((l) => `${l.name}: ${l.address}${l.phone ? ` (${l.phone})` : ''}`).join('\n')}`);
  }
  for (const f of config.faq ?? []) if (keyword(f.keywords).test(text) && !answers.includes(f.answer)) answers.push(f.answer);
  return answers.length ? answers.join('\n\n') : undefined;
}

const inWindow = ([from, to]) => (t) => toMin(t) >= from && toMin(t) < to;

/** from = how the owner's notes name the customer; phone = their number for the booking ('' if hidden).
 *  Typed details ("blow dry Friday at 2") fill what they can through understand(); anything missing or unclear is
 *  asked as a numbered question, and anything filled from typing is confirmed before booking.
 *  @returns {Promise<{state: object|null, replies: string[], owner?: string}>} */
export async function handle({ state, text, from, phone = '', chat = '', now, config, calendar }) {
  if (state && now - state.at > SESSION_MINUTES * 60e3) state = null; // an old half-finished booking starts over
  const keys = Object.keys(config.locations);
  const nameOf = (k) => config.locations[k].name;
  // A whole word in any script: \b only knows a-z, so it would never match Cyrillic, Arabic, Greek…
  const trigger = new RegExp(`(?<![\\p{L}\\p{N}])(${(config.triggers ?? DEFAULT_TRIGGERS).map((t) => escapeRe(t.trim())).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  // "Hi again, can I book…" partway through starts over. Not when it answers the question: at the name step
  // ("Booking for Thandi"), at the check ("yes, book it"), or when it starts with a number ("2, book me in").
  if (state && !['name', 'confirm'].includes(state.step) && !/^\s*\d/.test(text) && trigger.test(text)) state = null;

  const done = (replies, owner) => ({ state: null, replies, owner });
  const ask = (s, step, extra, reply) => ({ state: { ...s, ...extra, step, at: +now, wrong: 0 }, replies: [reply] });
  const again = (replies) => {
    const wrong = (state.wrong ?? 0) + 1;
    if (wrong >= MAX_WRONG) {
      return done([`Sorry, I couldn’t follow that. Someone from ${config.business} will message you to help with your booking.`],
        `${from} tried to book but got stuck at "${state.step}". Please message them.`);
    }
    return { state: { ...state, wrong, at: +now }, replies };
  };
  const heard = () => understand(text, config, now);
  // Typed details join the wish list; whatever is still unknown is filled from it later.
  const merge = (s, h) => {
    const got = Object.fromEntries(Object.entries(h ?? {}).filter(([, v]) => v !== undefined));
    // The newest detail wins: "saturday at 11" after "at 10" means 11:00.
    return Object.keys(got).length ? { ...s, wish: { ...s.wish, ...got }, typed: true } : s;
  };
  const servicesOf = (s, idx) => numbered(idx.map((j) => config.locations[s.location].services[j].name));

  /** Asks the next thing that's still missing, filling what it can from the wish list. */
  const proceed = async (s, intro) => {
    const w = s.wish ?? {};
    if (s.location === undefined) {
      if (keys.length === 1) s = { ...s, location: keys[0] };
      else if (w.location) { s = { ...s, location: w.location }; intro += `${nameOf(w.location)}. `; } else {
        const opts = w.locationOptions ?? keys;
        return ask(s, 'location', { choices: opts }, `${intro}Which ${config.location_word ?? 'location'}?\n${numbered(opts.map(nameOf))}${HINT}`);
      }
    }
    const loc = config.locations[s.location];
    if (s.service === undefined) {
      const all = loc.services.map((_, j) => j);
      const here = w.service ? all.filter((j) => w.service.includes(loc.services[j].name)) : [];
      if (here.length === 1) { s = { ...s, service: here[0] }; intro += `${loc.services[here[0]].name}. `; } else {
        const note = w.service && !here.length ? `Sorry, ${loc.name} doesn’t offer ${w.service.join(' or ')}. ` : '';
        const opts = here.length > 1 ? here : all;
        return ask(s, 'service', { choices: opts }, `${intro}${note}What would you like?\n${servicesOf(s, opts)}${HINT}`);
      }
    }
    const service = loc.services[s.service];
    if (!s.day) {
      const times = (iso) => freeTimes(config, calendar, s.location, service, iso, now, s.replacing);
      let note = '';
      let days;
      if (w.date) {
        if ((await times(w.date)).length) { s = { ...s, day: w.date }; intro += `${label(w.date)}. `; } else note = `Sorry, there are no free times for ${service.name} on ${label(w.date)}. `;
      } else if (w.dateOptions) {
        const open = [];
        for (const d of w.dateOptions) if ((await times(d)).length) open.push(d);
        if (open.length) days = open; else note = `Sorry, ${w.dateOptions.map(label).join(' and ')} ${w.dateOptions.length > 1 ? 'are' : 'is'} full. `;
      }
      if (!s.day) {
        if (!days) {
          days = await openDays(config, calendar, s.location, service, now, s.replacing);
          if (!days.length) return done([`Sorry, there are no open times for ${service.name} soon. Someone from ${config.business} will message you.`],
            `${from} wants ${service.name} at ${loc.name}, but there are no open times.`);
          if (w.window) {
            const fits = [];
            for (const d of days) if ((await times(d)).some(inWindow(w.window))) fits.push(d);
            if (fits.length) days = fits;
          }
        }
        return ask(s, 'day', { days }, `${intro}${note}Which day?\n${numbered(days.map(label))}`);
      }
    }
    if (!s.time) {
      const times = await freeTimes(config, calendar, s.location, service, s.day, now, s.replacing);
      let note = '';
      let list = times;
      if (w.time && times.includes(w.time)) { s = { ...s, time: w.time }; intro += `${w.time}. `; } else if (w.time) {
        // Never moved without asking: the nearest free times, as a numbered question.
        note = `Sorry, ${w.time} isn’t free. The nearest times are:\n`;
        list = [...times].sort((a, b) => Math.abs(toMin(a) - toMin(w.time)) - Math.abs(toMin(b) - toMin(w.time))).slice(0, 6).sort();
      } else if (w.window) {
        const fits = times.filter(inWindow(w.window));
        if (fits.length) list = fits; else note = 'Sorry, nothing is free then. ';
      }
      if (!s.time) return ask(s, 'time', { times: list }, `${intro}${note}${note.endsWith('\n') ? '' : 'What time?\n'}${numbered(list)}`);
    }
    if (!s.name) {
      if (w.name) s = { ...s, name: w.name };
      else return ask(s, 'name', {}, `${intro}Last step: what name should we book under?`);
    }
    if (s.typed) {
      const where = keys.length > 1 ? ` ${loc.name}` : '';
      const replaces = s.replacing ? `\nThis replaces your booking on ${s.replacingLabel}.` : '';
      return ask(s, 'confirm', {}, `${intro}Please check:\n${service.name} at ${config.business}${where}\n${label(s.day)} at ${s.time}\nName: ${s.name}${replaces}\n\nReply 1 to book or 2 to start again.`);
    }
    return book(s);
  };

  /** Books after checking the time once more: someone else may have taken it while this customer was choosing. */
  const book = async (s) => {
    const loc = config.locations[s.location];
    const service = loc.services[s.service];
    const still = await freeTimes(config, calendar, s.location, service, s.day, now, s.replacing);
    if (!still.includes(s.time)) {
      if (!still.length) return done([`Sorry, ${label(s.day)} has just filled up. Message “book” to pick another day.`]);
      return ask({ ...s, time: undefined }, 'time', { times: still }, `Sorry, ${s.time} was just booked by someone else. Can you come at another time?\n${numbered(still)}`);
    }
    await calendar.book({ id: randomUUID(), location: s.location, service: service.name, minutes: service.minutes, date: s.day, start: s.time,
      name: s.name, phone, chat, bookedAt: +now, status: 'booked' });
    const where = keys.length > 1 ? ` ${loc.name}` : '';
    const change = loc.phone ? `To change or cancel, call ${loc.phone}.` : 'To change or cancel, just message us.';
    const reply = `You’re booked! ✅\n\n${service.name} at ${config.business}${where}\n${label(s.day)} at ${s.time}\nName: ${s.name}\n\n${change}`;
    // A move: the old booking is cancelled only now that the new one is saved, so nobody is left without one.
    const old = s.replacing && (await calendar.list()).find((b) => b.id === s.replacing && b.chat === chat && b.status !== 'cancelled');
    if (old) {
      await calendar.update(old.id, { status: 'cancelled', cancelledAt: +now, movedTo: `${s.day} ${s.time}` });
      return done([reply], `${s.name} (${from}) moved ${service.name} from ${label(old.date)} ${old.start} to ${label(s.day)} ${s.time}.`);
    }
    return done([reply], `New booking: ${s.name} (${from}), ${service.name} at ${loc.name}, ${label(s.day)} ${s.time}.`);
  };

  /** This chat's bookings that haven't started and aren't cancelled, soonest first. Never anyone else's. */
  const upcoming = async () => {
    const here = localNow(now, config.time_zone);
    const nowKey = `${here.iso} ${toHHMM(here.min)}`;
    return (await calendar.list())
      .filter((b) => chat && b.chat === chat && b.status !== 'cancelled' && `${b.date} ${b.start}` > nowKey)
      .sort((x, y) => `${x.date} ${x.start}`.localeCompare(`${y.date} ${y.start}`));
  };
  const cancel = async (b) => {
    await calendar.update(b.id, { status: 'cancelled', cancelledAt: +now });
    const late = moment(b.date, b.start, config.time_zone) - now < 24 * 3600e3 ? ' Late cancellation (under 24 hours).' : '';
    return done([`Your ${b.service} on ${label(b.date)} at ${b.start} is cancelled. Message us any time to book again.`],
      `${b.name} (${from}) cancelled ${b.service} at ${config.locations[b.location]?.name ?? b.location}, ${label(b.date)} ${b.start}.${late}`);
  };
  /** A new time for the same service, location and name; the old booking stays until the new one is booked. */
  const change = (b) => {
    const j = config.locations[b.location]?.services.findIndex((x) => x.name === b.service) ?? -1;
    const s = { location: config.locations[b.location] ? b.location : undefined, ...(j >= 0 && { service: j }), name: b.name,
      replacing: b.id, replacingLabel: `${label(b.date)} at ${b.start}`, typed: true };
    return proceed(s, `Let’s find a new time for your ${b.service}. `);
  };

  const hi = `Hi! 👋 Let’s get you booked at ${config.business}.\n\n`;
  if (!state) {
    // A reply to a reminder: "1" confirms, "2" cancels, "3" changes the next reminded booking from this chat.
    // Anything else goes on as usual, so a "thanks!" after a reminder is still left for the owner.
    const three = /^\s*3[\s.!]*$/.test(text);
    if (chat && (isYes(text) || isNo(text) || three)) {
      const reminded = (await upcoming()).find((b) => b.reminders?.length);
      if (reminded) {
        if (three) return change(reminded);
        if (isNo(text)) return cancel(reminded);
        await calendar.update(reminded.id, { status: 'confirmed' });
        return done(['Thanks, see you then! 😊']);
      }
    }
    // "cancel" or "change": this chat's own upcoming bookings only. Short messages, or ones about a booking or a
    // service, so "I have to cancel our lunch on Friday" is left for the owner.
    // shortcut: reads the first 1,000 characters, like understand(): MOVE_WORDS took 13 s on "change" + 60,000 spaces.
    const head = text.slice(0, 1000);
    const wantsChange = MOVE_WORDS.test(head);
    if (chat && (wantsChange || CANCEL_WORDS.test(head)) && (trigger.test(head) || heard().service || head.trim().split(/\s+/).length <= 5)) {
      const mine = await upcoming();
      if (!mine.length) {
        return done([`I couldn’t find a booking from this chat. Someone from ${config.business} will help you.`],
          `${from} asked to cancel or change a booking, but none was made from this chat (maybe booked by phone or on another app). Please help them.`);
      }
      if (mine.length === 1) return wantsChange ? change(mine[0]) : cancel(mine[0]);
      const labels = mine.map((x) => `${x.service}, ${label(x.date)} at ${x.start}`);
      return ask({ action: wantsChange ? 'change' : 'cancel', ids: mine.map((x) => x.id), labels }, 'manage', {}, `Which booking?\n${numbered(labels)}${HINT}`);
    }
    const h = heard();
    // A booking starts with a trigger word, or with a service and when ("blow dry Friday morning"). A service alone
    // ("my nails broke lol") or a day alone ("see you Friday") is left for the owner.
    const when = h.date || h.dateOptions || h.time || h.window;
    if (!trigger.test(text) && !(h.service && when)) {
      // Not a booking: a common question gets its answer; anything else is left for the owner.
      const answer = faqAnswer(head, config);
      return answer ? done([answer]) : { state: null, replies: [] };
    }
    return proceed(merge({}, h), hi);
  }
  if (CANCEL.test(text)) return done([state.step === 'manage' ? 'No problem, nothing was changed.' : 'No problem, nothing was booked. Message us any time to book.']);

  // The answer to the question asked: a number from the list, or the same thing typed out.
  switch (state.step) {
    case 'location': {
      const h = pick(text, state.choices.length) < 0 ? heard() : undefined;
      const key = h ? (state.choices.includes(h.location) ? h.location : undefined) : state.choices[pick(text, state.choices.length)];
      if (!key) return again([`Please reply with a number:\n${numbered(state.choices.map(nameOf))}`]);
      return proceed(merge({ ...state, location: key }, h), `${nameOf(key)}. `);
    }
    case 'service': {
      const loc = config.locations[state.location];
      const i = pick(text, state.choices.length);
      const h = i < 0 ? heard() : undefined;
      const named = h?.service ? state.choices.filter((j) => h.service.includes(loc.services[j].name)) : [];
      const j = i >= 0 ? state.choices[i] : named.length === 1 ? named[0] : undefined;
      if (j === undefined) return again([`Please reply with a number:\n${servicesOf(state, state.choices)}`]);
      return proceed(merge({ ...state, service: j }, h && { ...h, service: undefined }), `${loc.services[j].name}. `);
    }
    case 'day': {
      const i = pick(text, state.days.length);
      const h = i < 0 ? heard() : undefined;
      const day = i >= 0 ? state.days[i] : state.days.includes(h.date) ? h.date : undefined;
      if (!day) return again([`Please reply with a number:\n${numbered(state.days.map(label))}`]);
      const loc = config.locations[state.location];
      if (!(await freeTimes(config, calendar, state.location, loc.services[state.service], day, now, state.replacing)).length) {
        // Not the customer's mistake: drop the full day and ask again without counting a wrong answer.
        const days = state.days.filter((d) => d !== day);
        if (!days.length) return done([`Sorry, ${loc.name} has just filled up. Message “book” to try again later.`]);
        return ask(state, 'day', { days }, `Sorry, ${label(day)} has just filled up. Please pick another day:\n${numbered(days.map(label))}`);
      }
      return proceed(merge({ ...state, day }, h && { ...h, date: undefined, dateOptions: undefined }), `${label(day)}. `);
    }
    case 'time': {
      const i = pick(text, state.times.length);
      const h = i < 0 ? heard() : undefined;
      const time = i >= 0 ? state.times[i] : state.times.includes(h.time) ? h.time : undefined;
      if (!time) return again([`Please reply with a number:\n${numbered(state.times)}`]);
      return proceed(merge({ ...state, time }, h && { ...h, time: undefined, window: undefined }), '');
    }
    case 'name': {
      const name = text.trim().replace(/\s+/g, ' ');
      if (name.length < 2 || name.length > 60 || /^\d+$/.test(name)) return again(['Please type the name for the booking.']);
      return proceed({ ...state, name }, '');
    }
    case 'manage': {
      const i = pick(text, state.ids.length);
      if (i < 0) return again([`Please reply with a number:\n${numbered(state.labels)}`]);
      const b = (await upcoming()).find((x) => x.id === state.ids[i]);
      if (!b) return done(['Sorry, that booking has just changed. Message “cancel” or “change” to try again.']);
      return state.action === 'change' ? change(b) : cancel(b);
    }
    case 'confirm': {
      if (isYes(text)) return book(state);
      if (isNo(text)) {
        // Starting again during a move keeps it a move, so the old booking is never left alongside a new one.
        const old = state.replacing && (await upcoming()).find((x) => x.id === state.replacing);
        return old ? change(old) : proceed({}, 'No problem, let’s start again.\n\n');
      }
      return again(['Please reply 1 to book or 2 to start again.']);
    }
    default:
      return done([]);
  }
}
