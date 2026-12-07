# WhatsApp Booking Bot

**Let customers book appointments on WhatsApp, around the clock, on the number they already message.**
A free, open-source booking bot for salons, barbers, nail techs, spas, clinics and any small business that takes
bookings on WhatsApp.

[![test](https://github.com/lawless-commits/whatsapp-booking-bot/actions/workflows/test.yml/badge.svg)](https://github.com/lawless-commits/whatsapp-booking-bot/actions/workflows/test.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node 22+](https://img.shields.io/badge/node-22%2B-brightgreen.svg)

- 💸 **No AI fees and no per-message costs.** Customers type what they want or pick from numbered options. Plain
  rules understand them, anything unclear is asked, and it never costs a cent to run.
- 📱 **Works with your normal WhatsApp.** It links like WhatsApp Web. You don't need the WhatsApp Business API,
  Meta approval or a new number.
- 🗓️ **Never double-books.** Taken times aren't offered, and the time is checked again just before booking.
- 🏠 **One location or many.** With one location the bot goes straight to your services.
- ⏰ **Reminders cut no-shows.** A day before and two hours before, customers get a reminder: reply 1 to confirm,
  2 to cancel (the slot is free at once) or 3 to change. Never at night, never twice.
- 🔁 **Customers manage their own bookings.** "Cancel" or "change" lists their upcoming bookings (only ones made from
  their own chat). A change keeps the old booking until the new time is booked, and you get a note either way.
- 💬 **Answers the usual questions.** Opening hours and addresses come from your settings, and you can add your own
  answers by keyword (prices, parking…). Anything else is left for you.
- 🔔 **You stay in the loop.** Every booking, and every customer who gets stuck, lands in your own chat.
- 🙋 **Leaves your other chats alone.** Only messages about booking start it. Friends, questions and complaints are
  left for you. When you reply to someone yourself, the bot stays out of that chat for two hours.

Customers can also just type what they want, in English or Afrikaans: *"blow dry Friday morning at City Centre"*,
*"kan ek 'n blow dry kry vir Saterdag 10:00"*. The bot fills in what it understood, asks only what's missing, and
always shows the details to confirm before booking. Anything unclear ("next Tuesday": this one or the one after?)
becomes a numbered question. It never guesses, and there's still no AI and no per-message cost.

## What your customers see

```
Customer: Hi, can I book please?
Bot:      Hi! 👋 Let's get you booked at Example Hair Studio.
          Which salon?
          1. City Centre
          2. Northside
          Reply with a number (0 to stop at any time).
Customer: 1
Bot:      City Centre. What would you like?
          1. Cut and blow dry
          2. Blow dry
          3. Colour
          4. Gel nails
Customer: 2
Bot:      Blow dry. Which day?
          1. Friday 4 Dec
          2. Saturday 5 Dec
          3. Tuesday 8 Dec
Customer: 1
Bot:      Friday 4 Dec. What time?
          1. 10:30
          2. 11:00
          3. 11:30
Customer: 1
Bot:      Last step: what name should we book under?
Customer: Thandi M
Bot:      You're booked! ✅
          Blow dry at Example Hair Studio City Centre
          Friday 4 Dec at 10:30
          Name: Thandi M
          To change or cancel, call 010 000 0000.
```

And in your own WhatsApp:

```
📅 Booking bot: New booking: Thandi M (+27820000000), Blow dry at City Centre, Friday 4 Dec 10:30.
```

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer and a computer that stays on, such as an old laptop, a
Raspberry Pi or a small cloud server.

```bash
git clone https://github.com/lawless-commits/whatsapp-booking-bot.git
cd whatsapp-booking-bot
npm ci                               # install first: the tests need the WhatsApp library too
npm test                             # every test should pass
cp config.example.json config.json   # then put in your business, hours and services
```

**Try it safely first.** `ONLY_FROM` makes the bot answer only the numbers you list, so real customers are left
alone while you test:

```bash
WA_NUMBER=27821234567 ONLY_FROM=27831234567 npm start
```

The first run prints a pairing code. On the business phone, open **WhatsApp → Linked devices → Link a device →
Link with phone number instead** and enter it. The link is saved in `auth/`, so you only do this once. Then message
"book" from the test number.

When you're happy, start it without `ONLY_FROM`. To keep it running after restarts, use systemd, pm2 or Docker.

| Setting | What it does |
| --- | --- |
| `WA_NUMBER` | The business's WhatsApp number in international format, without `+` (used for the pairing code) |
| `ONLY_FROM` | Comma-separated numbers the bot may answer. Leave it out to answer everyone |
| `OWNER_NUMBER` | Where booking notes go. The default is `WA_NUMBER`, which puts them in your "message yourself" chat |
| `CONFIG` | Settings file to use. The default is `config.json` |
| `AUTH_DIR` | Folder for the WhatsApp link. The default is `auth` |
| `STATE_DIR` | Folder for bookings, chats and the lock. The default is `state` |

### Several businesses on one computer

Each business gets its own folder with its own settings, WhatsApp link and bookings, and runs as its own copy of
the bot. On a Linux server with systemd:

```bash
# once per server: a "bot" user that owns the business folders, and the service
sudo useradd --system --home /srv/booking-bot --shell /usr/sbin/nologin bot
sudo mkdir -p /srv/booking-bot/clients && sudo chown bot: /srv/booking-bot/clients
sudo cp deploy/booking-bot@.service /etc/systemd/system/ && sudo systemctl daemon-reload

# per business (run as "bot", so the bot can read its private folder)
sudo -u bot scripts/new-client.sh city-barber   # creates /srv/booking-bot/clients/city-barber/{config.json,env,auth,state}
# edit its config.json, and in env set WA_NUMBER and put your own number in ONLY_FROM (it starts as 0: answers nobody), then:
sudo systemctl enable --now booking-bot@city-barber
journalctl -u booking-bot@city-barber -f   # the pairing code shows here the first time
```

The unit expects the app in `/srv/booking-bot/app`, a `bot` user, and Node 22+ installed system-wide at `/usr/bin/node`
(NodeSource or your distro's package; a per-user install such as nvm isn't visible to the service). Or use Docker, one container per business:

```bash
docker build -t booking-bot .
docker run -d --restart=always --user "$(id -u bot):$(id -g bot)" \
  -v /srv/booking-bot/clients/city-barber:/data --env-file /srv/booking-bot/clients/city-barber/env booking-bot
```

## Settings (`config.json`)

```jsonc
{
  "business": "Example Hair Studio",
  "location_word": "salon",            // "Which salon?" ("branch", "studio", …)
  "time_zone": "Africa/Johannesburg",  // any IANA time zone
  "triggers": ["book", "booking", "appointment"],  // words that start a booking, in any language or script
  "slot_minutes": 30,                  // start times every 30 minutes
  "notice_minutes": 60,                // earliest booking is an hour from now
  "days_ahead": 14,                    // how far ahead to look for open days
  "reminder_hours": [24, 2],           // reminders this many hours before a visit; leave out for none
  "quiet_hours": { "from": "20:00", "to": "07:00" },  // reminders due at night wait for the morning
  "summary_time": "07:00",             // your morning list of today's bookings; null for none
  "faq": [                             // your own answers; opening hours and addresses are answered for you
    { "keywords": ["price", "prices", "price list", "how much is", "how much does"], "answer": "Our prices are on our website." }
  ],
  "locations": {
    "city": {
      "name": "City Centre",
      "address": "12 Example Street",  // optional: for "what's your address?"
      "phone": "010 000 0000",         // optional: shown for changes and cancellations
      "hours": [
        { "days": ["Tuesday", "Wednesday", "Thursday"], "opens": "08:00", "closes": "17:00" },
        { "days": ["Saturday"], "opens": "08:00", "closes": "14:00" }
      ],
      "services": [
        { "name": "Cut and blow dry", "minutes": 40, "overlap": true, "aliases": ["haircut", "cut"] },
        { "name": "Colour", "minutes": 90 }
      ]
    }
  }
}
```

For a lunch break, list a day twice: `{ "days": ["Saturday"], "opens": "08:00", "closes": "12:00" }` and
`{ "days": ["Saturday"], "opens": "13:00", "closes": "17:00" }`.

The bot checks these settings when it starts and stops with a clear list of anything wrong, for example
`"tuesday" isn't a day; write it like "Tuesday"`.

`"aliases"` (on a location or a service) are other words customers use for it, like `["color", "dye"]` for
Colour or `["town"]` for City Centre. Small typos are understood without them.

`"overlap": true` lets a service be booked even when another booking is already at that time. This is useful for
quick services that a free stylist can fit in, such as cuts. Everything else waits for a free slot.

## How it works

- `src/flow.js` holds the whole conversation as plain logic, with no WhatsApp code in it: state and message in,
  replies out. That makes it easy to test and to reuse with Telegram, SMS or a website chat.
- `src/calendar-json.js` stores bookings in `state/bookings.json`. To use a different calendar, swap in one that
  has the same two functions:

  ```js
  { async bookings(location, date) { /* → [{ start: "10:00", minutes: 60 }] */ },
    async book({ location, service, minutes, date, start, name, phone }) { /* save it */ } }
  ```

- `src/understand.js` reads typed details (service, location, day, time, name) with plain rules: names, aliases,
  small typos, "tomorrow", "next Friday", "5 Dec", "2pm", "after 2", "morning", and Afrikaans words. It only
  fills what it's sure of; ties and gaps go back to the menu.
- `src/reminders.js` decides which bookings are due a reminder. `main.js` checks every minute, marks each one sent
  before sending it (so a restart can't send it twice), and replies of 1 or 2 confirm or cancel the booking.
- `src/summary.js` writes your morning message (today's bookings per location, sent once a day). `npm run bookings >
  bookings.csv` exports upcoming bookings for Excel or LibreOffice.
- `src/incoming.js` decides which messages to answer: private text chats only, never groups, status updates or
  your own messages.
- `src/lock.js` stops a second copy running on the same `STATE_DIR`.
- `src/ops.js` handles reconnect backoff, `state/health.json`, daily backups under `state/backups/`, and one-shot
  owner notes after a long outage or a logout.
- `src/main.js` connects to WhatsApp through [Baileys](https://github.com/WhiskeySockets/Baileys), the same way
  WhatsApp Web does. It answers private chats only, one message at a time per chat, and shows "typing…" at a
  human pace.

Only one copy of the bot can run at a time (`state/bot.lock`): a second copy would answer everyone twice. Customers
can send `0` to stop at any time, or ask to book again to start over. A half-finished booking resets after 30 minutes. After three answers
it can't use, the bot hands the customer over to you.

## Keeping it running

- **Reconnect:** network blips retry with exponential backoff (5s → 10s → … up to 5 minutes). Bookings and half-finished
  chats stay on disk, so a restart does not double-send or lose a confirmed booking.
- **Health:** every minute the bot writes `state/health.json` (`connected`, `lastTickAt`, last message time). Use it
  from a monitor, or just open it when something feels wrong.
- **Backups:** once a day it copies `bookings.json`, `chats.json` and `summary.json` into `state/backups/YYYY-MM-DD/`
  and keeps the last 7 days.
- **Owner alerts:** after about 10 minutes offline, you get one WhatsApp note when it comes back. If the link is
  logged out, the logs (and a note if anything can still send) tell you to delete `auth/` and pair again.
- **Logs:** the bot prints to stdout. With systemd, rotate via journald (`journalctl -u booking-bot@city-barber`).
  With Docker, set a log size limit, for example `--log-opt max-size=10m --log-opt max-file=3`.

### If WhatsApp logs the bot out

1. Stop the service (`systemctl stop booking-bot@city-barber` or stop the container).
2. Delete that business’s `auth/` folder (only `auth/`, not `state/`).
3. Start it again and enter the new pairing code from the logs on the phone
   (**WhatsApp → Linked devices → Link with phone number instead**).
4. Saved bookings in `state/` are unchanged.

## For the business owner (one page)

- Customers message your normal WhatsApp number. They can type what they want or pick from numbered options.
- They can **cancel** or **change** bookings made from their own chat; you still get a note either way.
- Friends, complaints and anything that isn’t booking (or a question you put in `faq`) stay for you — the bot stays quiet.
- If you reply in a chat yourself, the bot stays out of that chat for two hours.
- Reminders (if you turned them on) ask the customer to reply **1** confirm, **2** cancel, **3** change.
- Each morning (if `summary_time` is set) you get today’s bookings in your own chat.
- Export: on the server, `npm run bookings > bookings.csv`.
- To delete a customer’s data on request, remove their rows from `state/bookings.json` (and ask your installer if you
  want help). Keep `auth/` private — anyone with it can use your WhatsApp.

## Good to know

- **This is not an official WhatsApp product.** Linking a bot to a normal WhatsApp account is against WhatsApp's
  terms, and WhatsApp can ban numbers it thinks are spam. This bot keeps the risk low: it only replies to people who
  message first, never in groups, and at a typing pace. The risk isn't zero, though. **Use it at your own risk.** If
  you send marketing or contact people first, use the official WhatsApp Business API instead.
- Customer names and numbers are saved on your own computer in `state/`. Look after them, and follow your
  country's privacy law (such as POPIA in South Africa or GDPR in Europe).
- Keep `auth/` private. Anyone with it can use your WhatsApp.

## Roadmap

Ideas are welcome, and so are pull requests:

- [ ] Calendars: Google Calendar, Booksy, Fresha, Square, Cal.com
- [ ] Choosing a staff member
- [ ] Messages in other languages
- [ ] Official WhatsApp Cloud API transport (same booking flow)

## Contributing

```bash
npm ci     # once: some tests import the WhatsApp library, so they fail without it
npm test   # runs every test; no phone or WhatsApp account needed
```

Open an issue before a big change. Keep the bot free to run: no paid APIs in the core.

## License

[MIT](LICENSE). If it saves you time, a ⭐ helps other small businesses find it.
