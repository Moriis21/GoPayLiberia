# Configuration: real phones

Settings for running the demo on real phones (branches `real-phones` and `mobile-ready`). Every one of them in sections 1 to 4 is **off by default**: with none of them set, GoPay behaves exactly as before. They go in `.env` (practice) or `.env.live` (live). Both files are ignored by git. Never put passwords, keys, tokens, PINs or real phone numbers anywhere else.

The other settings (database, hub, feature switches such as `USSD_ENABLED` and `PHONE_SIMULATOR_ENABLED`) are described in the README.

## 1. Phones in the browser

| Setting | Default | What it does |
|---|---|---|
| `DEVICE_MODE_ENABLED` | off | On a real phone (small touch screen) the smartphone, basic phone, USSD phone and Sapo Wallet fill the whole screen with no drawn frame. On a laptop the drawn phone stays. Adds real vibration (`navigator.vibrate`) for a new bill and short buzzes on keys, a settings button for the SIM and phone type, and a "Keyboard" button that opens the phone's own keyboard for text messages. Force it with `?device=1` or turn it off with `?device=0` in the address. |
| `PWA_ENABLED` | off | "Install as an app": a manifest and icons for Sapo Wallet, the citizen phone and the USSD phone, and a small service worker that keeps the pages' files for a quick start. It never stores payments, bills or receipts (`/api`, `/r`, `/p`, `/verify` are always fetched live). Needs HTTPS (or localhost). When it is turned off again, an installed copy removes its own worker. |
| `DEMO_DEVICES_ENABLED` | off | Admin page **Demo devices**: one QR code per phone page (smartphone, basic phone, USSD phone, Sapo Wallet) with the demo number already chosen, for judges to scan. |
| `PUBLIC_BASE_URL` | (none) | The HTTPS address phones use, for example the ngrok address. The QR codes, Pay now links and callback addresses are built from it. |

## 2. Real SMS

Every SMS still goes to the GoPay outbox and to the phone simulator exactly as before. On top of that, an SMS for a demo number listed in `PHYSICAL_DEVICE_MAP` is also sent to the real phone that number stands for.

| Setting | Default | What it does |
|---|---|---|
| `SMS_PROVIDER` | `simulated` | `simulated`, `android_gateway`, `africastalking` or `twilio`. |
| `PHYSICAL_DEVICE_MAP` | (empty) | `demo number=real number`, comma separated, real numbers with `+` and the country code. Example: `231555000001=+231XXXXXXXXX,89898989=+231YYYYYYYYY`. **This is the allow list**: no other number ever gets a real SMS. The hub keeps using the demo (test) number. |
| `SMS_REAL_MAX_PER_HOUR` | `20` | At most this many real SMS an hour. The rest stay simulated and the Notification log says "Hourly limit reached". |
| `SMS_PROVIDER_TIMEOUT_MS` | `10000` | How long to wait for the provider. A payment never waits: real SMS are sent in the background. |
| `SMS_INBOUND_ENABLED` | off | A mapped phone can text `BILL <pay code>` to the gateway phone and gets the bill and its Pay now link back. GoPay never accepts a PIN by SMS: a message that looks like one gets a warning, and the text is not stored. |
| `SMS_CALLBACK_TOKEN` | (none) | A random secret of 16 characters or more, part of the addresses providers call: `/api/sms/status/<provider>/<token>` (delivery reports) and `/api/sms/inbound/<provider>/<token>` (incoming texts). Without it they answer 404. |

**If the provider is down, slow, refuses the password or is not set up**: the SMS stays simulated, the reason is written to the server log and to the Notification log ("Failed, kept simulated"), and nothing else changes.

**What is stored**: a `real_delivery` row per attempt with a masked number only (`****1234`), the provider, the status (Sending, Sent, Delivered, Failed, Hourly limit reached, Not set up) and the provider's reason. The Notification log shows it in a **Real delivery** column, which appears only when real sending is on.

### android_gateway: SMS Gateway for Android (free, open source)

The app turns a spare Android phone with a SIM into an SMS sender. Website: sms-gate.app. Source: github.com/capcom6/android-sms-gateway.

1. Take a spare Android phone (Android 5 or newer) with a SIM card that can send SMS (Lonestar Cell MTN or Orange, with SMS credit).
2. Install **SMS Gateway for Android** (developer capcom6) from Google Play, or the APK from the GitHub "Releases" page.
3. Open it and allow it to send and read SMS.
4. Switch on **Local Server**. The app shows its address (for example `http://192.168.1.50:8080`), a **username** and a **password**.
5. Put the laptop and the gateway phone on the **same Wi-Fi**. (In Wi-Fi settings, turn off "client isolation" if the laptop cannot reach the phone.)
6. On the laptop, test it (replace the values): open `http://192.168.1.50:8080/health` in a browser. It should answer with a status.
7. In `.env`:
   ```
   SMS_PROVIDER=android_gateway
   SMS_GATEWAY_URL=http://192.168.1.50:8080
   SMS_GATEWAY_USER=<username from the app>
   SMS_GATEWAY_PASSWORD=<password from the app>
   PHYSICAL_DEVICE_MAP=231555000001=+231XXXXXXXXX
   ```
8. Restart GoPay and issue a bill to `231555000001`. The SMS appears in the simulator and arrives on the real phone. The Notification log shows Sent, then Delivered (GoPay asks the gateway every 15 seconds).

The app's **Cloud server** mode also works (no shared Wi-Fi needed): set `SMS_GATEWAY_URL=https://api.sms-gate.app/3rdparty/v1` and the cloud username and password the app shows.

**Incoming texts** (`SMS_INBOUND_ENABLED=true`): the gateway sends them to GoPay by webhook, which must be HTTPS. Register it once from the laptop (replace the values):

```
curl -X POST -u <user>:<password> -H "Content-Type: application/json" http://192.168.1.50:8080/webhooks -d "{\"url\":\"https://<PUBLIC_BASE_URL host>/api/sms/inbound/android_gateway/<SMS_CALLBACK_TOKEN>\",\"event\":\"sms:received\"}"
```

### africastalking: Africa's Talking (ready adapter)

| Setting | What it is |
|---|---|
| `AT_USERNAME` | Your app username (`sandbox` for the sandbox). |
| `AT_API_KEY` | The API key from the dashboard. |
| `AT_SENDER_ID` | Optional. An approved sender ID or short code. |
| `AT_SANDBOX` | `true` to use the sandbox (free, messages appear in the web simulator). |

Setup: create an account at africastalking.com, create an app, generate the API key. Check that Liberia is covered for your account. For delivery reports, set the SMS delivery callback in the dashboard to `https://<your address>/api/sms/status/africastalking/<SMS_CALLBACK_TOKEN>`. For incoming texts, set the incoming messages callback to `https://<your address>/api/sms/inbound/africastalking/<SMS_CALLBACK_TOKEN>`.

### twilio: Twilio (ready adapter)

| Setting | What it is |
|---|---|
| `TWILIO_ACCOUNT_SID` | Account SID (starts with `AC`). |
| `TWILIO_AUTH_TOKEN` | Auth token. |
| `TWILIO_FROM` | A Twilio number in `+` format, or a Messaging Service SID (starts with `MG`). |

Setup: create an account at twilio.com, buy or use the trial number, and on a trial account verify each real phone number you send to. Delivery reports come back automatically when `PUBLIC_BASE_URL` is HTTPS and `SMS_CALLBACK_TOKEN` is set. For incoming texts, set the number's "A message comes in" webhook to `https://<your address>/api/sms/inbound/twilio/<SMS_CALLBACK_TOKEN>`. Check Twilio's coverage and sender rules for Liberia first.

## 3. Real email

| Setting | Default | What it does |
|---|---|---|
| `EMAIL_PROVIDER` | (not set) | `simulated`: every email stays in the outbox, even with SMTP set. `smtp`: real email, **only to `EMAIL_ALLOW_LIST`**. Not set: the earlier rule (real email to anyone when `SMTP_HOST` is set). |
| `EMAIL_ALLOW_LIST` | (empty) | Email addresses that may receive real email, comma separated. Every other email stays in the outbox, and the Notification log says "Not on allow list". |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | (none) | The mail server, as before. |
| `OFFICIAL_RECEIPTS_ENABLED` | off | Needed for the branded receipt PDF attached to the "Payment received" email. |

If the mail server fails, the email is marked Failed in the outbox, the reason is logged, and nothing else changes. Bills and payments never wait for email.

### Gmail with an app password

1. Use a Gmail account for the demo (not a personal main account if you can avoid it).
2. Turn on **2-Step Verification**: myaccount.google.com, Security, 2-Step Verification.
3. Open myaccount.google.com/apppasswords, type the name `GoPay`, and press Create. Google shows a 16-letter password once. Copy it (without spaces).
4. In `.env`:
   ```
   EMAIL_PROVIDER=smtp
   EMAIL_ALLOW_LIST=<your own address>
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_USER=<the Gmail address>
   SMTP_PASS=<the 16-letter app password>
   SMTP_FROM=GoPay Liberia <the Gmail address>
   OFFICIAL_RECEIPTS_ENABLED=true
   ```
5. Restart GoPay. In Notification settings, **Email check**, send a test email to your own address. Gmail allows about 500 emails a day.

To stop it at any time, delete the app password on the same Google page.

## 4. Real USSD

| Setting | Default | What it does |
|---|---|---|
| `USSD_PROVIDER` | `simulated` | `aggregator` turns on the standard USSD callback (Africa's Talking format) at `/api/ussd/callback/<USSD_CALLBACK_TOKEN>` and the admin page **USSD callback test**. |
| `USSD_CALLBACK_TOKEN` | (none) | A random secret of 16 characters or more. Without it the callback answers 404. |
| `USSD_ALLOW_IPS` | (empty) | Optional. The aggregator's addresses; every other caller gets 404. |
| `USSD_SERVICE_CODE` | `*384*227#` | Only shown on the test page. |

Dialling a code on a physical phone needs an operator or aggregator: see [Real USSD Setup](Real%20USSD%20Setup.md).

## 5. Mobile device mode (branch `mobile-ready`)

The phone simulators on real phones, live, with **simulated transactions only** (mock switch, practice wallets, simulated SMS and email). Steps for opening it on a phone: README, "Use it on a real phone".

| Setting | Default | What it does |
|---|---|---|
| `MOBILE_DEVICE_MODE` | on | Set to `false` and GoPay behaves exactly as before. When on: (1) `PHONE_SIMULATOR_ENABLED`, `DEVICE_MODE_ENABLED`, `PWA_ENABLED` and `DEMO_DEVICES_ENABLED` are on unless your `.env` sets them; (2) live updates (below); (3) the three demo phone numbers become practice wallets in mock mode; (4) phone moves: Back stays in the app, swipe up goes home, keys act on touch down, hold 0 for +; (5) the Demo devices page shows a large code per demo number with green dots and Send test message; (6) the phone inbox allows 120 checks a minute per number instead of 40. |
| `PUBLIC_BASE_URL` | (none) | The address phones use: `http://<laptop Wi-Fi address>:3001` on Wi-Fi, or the `https://` tunnel address. The Demo devices codes are built from it. |

**Live updates.** Phones and portal pages hold an open connection (server-sent events) to `/api/live`. It only says "something changed"; the page then fetches the data through the usual endpoints, so who may see what is unchanged:

- `/api/live/phone?msisdn=<demo number>&kind=smart|basic|ussd`: demo numbers only. A new SMS for that number, or a new email, arrives in about 0.2 s on Wi-Fi (under 2 s required). Payment steps update How it works.
- `/api/live/portal`: signed-in users only. A new bill or a payment refreshes the open page (references, reference detail, dashboards, notifications, batches, approvals, issues, settlement, hub). A page where you are typing is never refreshed.
- `/api/live/devices` and `/api/live/test-message`: administrators only (Demo devices).
- If the connection drops, the page shows "Reconnecting", tries again with growing pauses (up to 15 s), shows "Back online" and catches up. While it is down, it checks every 3 seconds.
- The page trusts the stream only once the server's first message has arrived, and a ping comes every 15 s. Some tunnels and proxies open the stream but hold its messages back: the page then quietly checks every 3 seconds, and after 40 s of silence it opens the stream again.

**Demo phone numbers** (made up, not real people): 89898989 (Comfort Kollie), 181818118 (James Sumo), 28282828 (Hawa Kamara). Each gets a practice wallet with USD 1,000 and LRD 100,000, added once when the app starts in mock mode, never on the live hub.

**`.env.practice`.** The practice app reads `.env` first, then `.env.practice` (git ignores both): `node --env-file=.env --env-file=.env.practice src/server.js`. Keep feature switches for practice in `.env.practice`, so the automated tests (which read only `.env`) see the default settings.

## 6. Landing page (branch `mobile-ready`)

| Setting | Default | What it does |
|---|---|---|
| `LANDING_PAGE_ENABLED` | on | Set to `false` and GoPay behaves exactly as before: `/` is the portal. When on: `/` is the landing page, the portal is at `/portal`, an old link such as `/#/batches` opens `/portal#/batches`, the install file starts at `/portal`, and `/landing/qr.svg?to=phone|ussd|demo` draws the QR codes. |
| `PUBLIC_BASE_URL` | (none) | The address inside the landing page's QR codes. Without it, the address the page was opened with. |

## Making a random token

```
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```
