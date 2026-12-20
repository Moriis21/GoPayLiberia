# Real USSD Setup

How GoPay's USSD menu can run on a real phone, by dialling a short code such as `*384*227#`.

## The honest part first

Dialling a `*code#` on a physical phone only reaches GoPay if a **mobile network operator** routes that code to us. No app, website or phone setting can do this on its own: the phone sends the code to the operator's network, and the operator decides where it goes. So real USSD needs one of these:

- **Lonestar Cell MTN** (MTN Liberia), directly, or
- **Orange Liberia**, directly, or
- a **USSD aggregator** that is already connected to the operators (for example Africa's Talking, where it covers Liberia, or a local aggregator).

Until then, the demo uses the USSD simulator pages (`/ussd.html` and the basic phone in `/phone.html`). They run the very same menus and pay through the very same endpoints.

GoPay's side is ready: the callback is built, tested and off by default.

## What GoPay already does

With `USSD_PROVIDER=aggregator`, GoPay answers the standard USSD callback that Africa's Talking and most aggregators use:

- For every step of a session the aggregator sends `POST` with the form fields `sessionId`, `serviceCode`, `phoneNumber` and `text`. `text` is every answer so far, joined by `*` (empty on the first request).
- GoPay replies with plain text that starts with `CON` (show this and wait for an answer) or `END` (show this and close the session).
- The menus are the ones the simulator runs (`public/ussd-core.js`): Pay government, Check a bill, My last receipt, wrong pay code, wrong PIN (3 tries), cancel, already paid, amount checks. Payments go through the same citizen endpoints as Sapo Wallet. Nothing in the payment path is different.
- A session lives at most 180 seconds. When it times out or the person leaves, GoPay frees any bill it was holding, so nothing is charged.
- A repeated request (aggregators retry) shows the same screen again; it never moves the session on twice.
- Dialling with a pay code (for example `*384*227*123456#`) goes straight to that bill: aggregators send the extra digits as the first answer.

## What to ask the operator or aggregator for

1. **A USSD short code** (shared or dedicated), for example `*384*227#`. A shared code with a GoPay extension is cheaper and faster to get than a dedicated one.
2. **Routing of that code to our callback URL**:
   `https://<your GoPay address>/api/ussd/callback/<USSD_CALLBACK_TOKEN>`
   It must be HTTPS. The token is a long random secret that you choose (see below).
3. **The format**: "Africa's Talking style" (sessionId, serviceCode, phoneNumber, text; reply CON or END). If they use a different format (some operators use XML or JSON), a small adapter is needed in `src/ussd/aggregator.js`; the menus stay the same.
4. **Their server addresses (IP allow list)**, so that only they can call the callback. Put them in `USSD_ALLOW_IPS`.
5. **Session timeout** on their side (usually 120 to 180 seconds) and the maximum screen length (usually 160 to 182 characters). GoPay's screens are written to fit.
6. **Test access** (a sandbox or test SIMs) before going live.
7. For a government service: the operator will usually ask for a letter from the agency, a signed service agreement, and the content of the menus. Allow a few weeks.

Africa's Talking also has a free **sandbox** with a phone simulator in the browser, which can call your callback through an HTTPS address (for example an ngrok tunnel). That is a good first real test without any operator paperwork.

## Settings (in `.env`, never in git)

| Setting | What it does |
|---|---|
| `USSD_PROVIDER` | `simulated` (default) or `aggregator`. With `simulated` the callback answers 404. |
| `USSD_CALLBACK_TOKEN` | A random secret of 16 characters or more. It is part of the callback URL. Without it the callback answers 404. |
| `USSD_ALLOW_IPS` | Optional. The aggregator's addresses, comma separated. Every other caller gets 404. |
| `USSD_SERVICE_CODE` | Optional. The code shown on the test page, for example `*384*227#`. |
| `PHYSICAL_DEVICE_MAP` | Optional. When a mapped real phone dials in, it pays from the demo wallet it stands for (see the README, "Real phones"). Any other phone uses its own number as the wallet. |
| `USSD_DEMO_PIN` | As before: when set, the PIN must match; when not set, any 4 digits work and the menu says so. |

`USSD_ENABLED=true` must also be on (as for the simulator).

To make a token: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`

## Test it without an operator

1. Set `USSD_PROVIDER=aggregator` and a `USSD_CALLBACK_TOKEN` in `.env` and restart the app.
2. Sign in as `admin` and open **USSD callback test** in the menu.
3. Choose a phone, press **Dial**, and answer the menus. The page sends exactly what an aggregator sends and shows every raw `CON` or `END` reply.

From a command line (replace the token):

```
curl -X POST http://localhost:3001/api/ussd/callback/<token> -d sessionId=test1 -d serviceCode=*384*227# -d phoneNumber=+231555000001 -d text=
curl -X POST http://localhost:3001/api/ussd/callback/<token> -d sessionId=test1 -d serviceCode=*384*227# -d phoneNumber=+231555000001 -d text=1
```

## Security notes

- The callback is only reachable with the secret token, and optionally only from the aggregator's addresses.
- The PIN is part of `text` (that is how USSD works). GoPay never logs or stores it; the test page hides it.
- The real wallet PIN check belongs to the wallet provider in production. In this demo the PIN rule is the same as the simulator's.
