// What a typed message says about a booking, with plain rules and no AI. It fills only what it is sure of: a
// service or location that two names fit equally, or a day that could be two dates, comes back as options to ask
// about. Never guesses a booking; flow.js still checks everything against the free times.

const STOP = new Set(['and', 'or', 'the', 'only', 'with', 'of', 'a', 'an', 'for', 'per', 'en', 'die']);
const WEEKDAYS = [ // getUTCDay order; English, short forms and Afrikaans
  // No 'sun', 'sat', 'mon' or 'wed': they're everyday words ("is the sun out?", "c'mon").
  ['sunday', 'sondag'], ['monday', 'maandag'], ['tuesday', 'tue', 'tues', 'dinsdag'],
  ['wednesday', 'woensdag'], ['thursday', 'thu', 'thur', 'thurs', 'donderdag'], ['friday', 'fri', 'vrydag'],
  ['saturday', 'saterdag'],
];
const MONTHS = [
  ['january', 'jan', 'januarie'], ['february', 'feb', 'februarie'], ['march', 'mar', 'maart'], ['april', 'apr'],
  ['may', 'mei'], ['june', 'jun', 'junie'], ['july', 'jul', 'julie'], ['august', 'aug', 'augustus'],
  ['september', 'sep', 'sept'], ['october', 'oct', 'okt', 'oktober'], ['november', 'nov'], ['december', 'dec', 'des', 'desember'],
];
const PARTS = [ // part of the day: [from, to) in minutes
  [/\b(morning|oggend|soggens)\b/, [0, 720]],
  [/\b(afternoon|middag|smiddags|namiddag)\b/, [720, 1020]],
  [/\b(evening|tonight|aand|vanaand)\b/, [960, 1440]],
];
const words = (list) => list.flat().join('|');
const WEEKDAY_RE = new RegExp(`\\b(next\\s+|volgende\\s+)?(${words(WEEKDAYS)})\\b`);
const MONTH_RE = words(MONTHS);

/** Lower case, accents and punctuation removed: "Môre, 14:00!" -> "more 14:00". Keeps : / and h for times and dates. */
const normalise = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9:/'\s]/g, ' ').replace(/\s+/g, ' ').trim();
const tokensOf = (s) => normalise(s).replace(/[:/']/g, ' ').split(' ').filter((t) => t && !STOP.has(t));

// Edit distance with swapped neighbours counting as one change ("blwo" -> "blow").
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
// Short words must be exact ("dry" is not "day"); longer ones may have one typo, long ones two.
// The length check skips the distance when it can't be close: a 50,000-letter word took about a second.
const close = (word, target) => word === target || (target.length >= 4 && Math.abs(word.length - target.length) <= 2 && distance(word, target) <= (target.length >= 8 ? 2 : 1));

/** How many words of `name` the message contains, if it contains all of them; otherwise 0. One typed word
 *  "blowdry" counts as "blow dry" (but two typed words are never joined: "get blowdry" is not "cut blowdry"). */
function matches(name, text) {
  const want = tokensOf(name);
  if (!want.length) return 0;
  const all = want.join('');
  if (want.length > 1 && text.some((w) => close(w, all))) return want.length;
  return want.every((w) => text.some((t) => close(t, w))) ? want.length : 0;
}

/** The best-matching names: the ones matching the most words. Several = a tie, to be asked about. */
function best(candidates, text) {
  let top = 0; let found = [];
  for (const [value, names] of candidates) {
    const score = Math.max(...names.map((n) => matches(n, text)));
    if (score > top) { top = score; found = [value]; } else if (score && score === top && !found.includes(value)) found.push(value);
  }
  return found;
}

// The business's today as YYYY-MM-DD.
const todayIn = (now, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const weekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const comingWeekday = (today, day) => addDays(today, (day - weekday(today) + 7) % 7);
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
// The next time this day of the month comes round (this month or next, this year or next).
function nextDate(today, month, day) {
  const [y, m] = today.split('-').map(Number);
  for (const [yy, mm] of month ? [[y, month], [y + 1, month]] : [[y, m], [m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1]]) {
    const candidate = iso(yy, mm, day);
    const real = new Date(`${candidate}T12:00:00Z`).toISOString().slice(0, 10) === candidate; // no 31 Feb
    if (real && candidate >= today) return candidate;
  }
  return undefined;
}

// "2" said about a salon visit means 14:00; 8-11 are mornings, 12 is noon.
const businessHour = (h) => (h >= 1 && h <= 7 ? h + 12 : h);
const hhmm = (h, m = 0) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/** @returns {{ service?: string[], location?: string, locationOptions?: string[], date?: string,
 *   dateOptions?: string[], time?: string, window?: [number, number], name?: string }} */
export function understand(text, config, now) {
  // shortcut: reads the first 1,000 characters; booking requests are short, and every chat waits while this runs.
  text = text.slice(0, 1000);
  const out = {};
  const raw = text.toLowerCase();
  let t = normalise(text);

  // The customer's own name, only when said outright.
  const named = text.match(/\b(?:my name is|name is|naam is|my naam is|name:)\s+([A-Za-zÀ-ÿ'-]+(?: [A-Za-zÀ-ÿ'-]+){0,2})/i);
  if (named) {
    out.name = named[1].replace(/\b\w/g, (c) => c.toUpperCase());
    t = normalise(text.replace(named[0], ' '));
  }

  // Days. Dates are read first, and taken out, so their numbers aren't read as times.
  const today = todayIn(now, config.time_zone);
  const days = [];
  const take = (re, fn) => { t = t.replace(re, (...m) => { fn(m); return ' '; }); };
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_RE})\\b`, 'g'), (m) => days.push(nextDate(today, monthOf(m[2]), +m[1])));
  take(new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g'), (m) => days.push(nextDate(today, monthOf(m[1]), +m[2])));
  // "1/2 head" and "3/4 leg" are salon fractions, not dates.
  take(/\b(\d{1,2})\/(\d{1,2})\b/g, (m) => days.push(+m[2] >= 1 && +m[2] <= 12 && !(+m[1] < +m[2] && +m[2] <= 4) ? nextDate(today, +m[2], +m[1]) : undefined));
  take(/\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/g, (m) => days.push(nextDate(today, 0, +m[1])));
  if (/\b(today|vandag)\b/.test(t)) days.push(today);
  if (/\b(tomorrow|tmrw)\b/.test(t) || /(^|[^a-z])môre([^a-z]|$)/.test(raw)) days.push(addDays(today, 1));
  let options;
  const wd = t.match(WEEKDAY_RE);
  if (wd) {
    const day = WEEKDAYS.findIndex((names) => names.includes(wd[2]));
    const coming = comingWeekday(today, day);
    if (wd[1]) options = [coming, addDays(coming, 7)]; // "next Tuesday": this coming one or the one after? Ask.
    else if (days.length && weekday(days[0]) !== day) options = [coming, days[0]].sort(); // "Tuesday 9 Dec" (a Wednesday)
    else if (!days.length) days.push(coming);
  }
  if (/\b(this weekend|weekend|naweek)\b/.test(t)) {
    const sat = comingWeekday(today, 6);
    options = weekday(today) === 0 ? [today] : [sat, addDays(sat, 1)];
  }
  const known = [...new Set(days.filter(Boolean))];
  if (options) out.dateOptions = options;
  else if (known.length === 1) out.date = known[0];
  else if (known.length > 1) out.dateOptions = known.sort();

  // Times.
  let time;
  t = t.replace(/\b(\d{1,2})[:h.](\d{2})\s*(am|pm|a\s?m|p\s?m)?\b/, (_, h, m, ap) => {
    let hour = +h;
    if (ap?.startsWith('p') && hour < 12) hour += 12;
    if (ap?.startsWith('a') && hour === 12) hour = 0;
    if (hour <= 23 && +m <= 59) time = hhmm(hour, +m);
    return ' ';
  });
  if (!time) {
    const m = t.match(/\b(\d{1,2})\s*(am|pm|a\s?m|p\s?m)\b/);
    if (m && +m[1] >= 1 && +m[1] <= 12) time = hhmm(m[2].startsWith('p') ? (+m[1] % 12) + 12 : +m[1] % 12);
  }
  if (!time && /\b(12\s+noon|noon|midday)\b/.test(t)) time = '12:00';
  if (!time) {
    const m = t.match(/\b(\d{1,2})\s*o\s?'?\s?clock\b/) ?? t.match(/\b(?:at|@|om)\s+(\d{1,2})\b/);
    if (m && +m[1] >= 1 && +m[1] <= 12) time = hhmm(businessHour(+m[1]));
  }
  let window;
  for (const [re, range] of PARTS) if (re.test(t)) window = range;
  if (!time) {
    const m = t.match(/\b(\d{1,2})\s+(?:in the\s+|this\s+)?(morning|afternoon|evening)\b/);
    if (m && +m[1] >= 1 && +m[1] <= 12) {
      time = hhmm(m[2] === 'morning' ? +m[1] % 12 : (+m[1] % 12) + 12);
      window = undefined;
    }
  }
  const after = t.match(/\b(?:after|from|na|vanaf)\s+(\d{1,2})\b/);
  const before = t.match(/\b(?:before|voor)\s+(\d{1,2})\b/);
  if (!time && after && +after[1] <= 12) window = [businessHour(+after[1]) * 60, 1440];
  if (!time && before && +before[1] <= 12) window = [0, businessHour(+before[1]) * 60];
  if (time) out.time = time;
  else if (window) out.window = window;

  // Services and locations, by name or alias.
  const words2 = tokensOf(t);
  const locations = best(Object.entries(config.locations).map(([key, l]) => [key, [l.name, ...(l.aliases ?? [])]]), words2);
  if (locations.length === 1) out.location = locations[0];
  else if (locations.length > 1) out.locationOptions = locations;
  // Every location's services: "gel nails at Northside" is understood even if Northside doesn't do them, so the
  // conversation can say so instead of ignoring the request.
  const services = best(Object.keys(config.locations).flatMap((k) => config.locations[k].services.map((s) => [s.name, [s.name, ...(s.aliases ?? [])]])), words2);
  if (services.length) out.service = services.sort();
  return out;
}

function monthOf(word) {
  return MONTHS.findIndex((names) => names.includes(word)) + 1;
}
