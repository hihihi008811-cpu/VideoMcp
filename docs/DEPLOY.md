# Deploy VideoMCP from an Android phone

You need a GitHub account and a Cloudflare account. Use Chrome, not the GitHub app.
If a button is missing, turn on **Desktop site** in Chrome's menu. Dashboard labels
can change slightly over time.

## 1. Put the code on GitHub

1. Create a new repository named `videomcp` and tick **Add a README**.
2. **Add file → Create new file**. As the name, type `.github/workflows/unpack.yml`
   (the slashes create folders). Paste the contents of `unpack.yml` and commit.
3. **Add file → Upload files**, choose the VideoMCP ZIP you were given, commit.
4. Open the **Actions** tab and wait for **Unpack and check** to finish. A green tick
   means the type check, tests and build passed. If it is red, open the failed step,
   copy the error and send it to Claude.

## 2. Create the database

1. Cloudflare dashboard → **Storage & Databases → D1** → **Create database**.
2. Name it `videomcp` and copy its **Database ID**.

## 3. Deploy

1. **Workers & Pages → Create → Import a repository**, choose your repository.
2. Project name: `videomcp` (it must match `wrangler.jsonc`).
3. Build command: `npm run build`
4. Deploy command: `npm run deploy`
5. Add a **build variable** `D1_DATABASE_ID` with the ID from step 2.
6. Deploy. This also creates the database tables.

## 4. Add secrets

Open the Worker → **Settings → Variables and Secrets** and add, as type **Secret**:

| Name | Value |
| --- | --- |
| `AUTH_PEPPER` | 40 or more random characters from a password manager. Keep a copy. Changing it breaks every password. |
| `INVITE_CODE` | A code people must enter to register. Strongly recommended. |

## 5. Check it

Open `https://videomcp.<your-subdomain>.workers.dev/api/health`. You want:

```json
{"ok":true,"database":true,"authConfigured":true}
```

Then open the site and create your account.

## 6. Take payments by bank QR

Skip this and the site works without top-ups.

1. In Cloudflare, add these three as type **Secret** (a plain text variable is erased on the
   next deploy). If you already added `SEPAY_ACCOUNT`, `SEPAY_BANK` and `SEPAY_ACCOUNT_NAME`,
   they are used and you can skip this step.

| Name | Value |
| --- | --- |
| `PAY_ACCOUNT` | Your bank account number |
| `PAY_BANK` | Short bank name used by vietqr.app, for example `Vietcombank` |
| `PAY_ACCOUNT_NAME` | Account holder, without accents |

2. A buyer picks a package, scans the QR code and taps **I have transferred**. Nothing is
   added yet.
3. **You** open your banking app, find the money, then on the site: **Dashboard → Check
   payments**. Type the amount that arrived and the bank transaction code, tick the box and
   **Approve**. If the money never came, **Reject** with a reason the buyer can read.

Rules the site keeps:

- Purchased Credits are added only by your approval.
- One order is paid once, and one bank transaction code can pay for only one order.
  **Copy the code exactly** from your bank: a mistyped code cannot be recognised as a repeat.
- Every decision is kept in a history that cannot be edited.
- A rejected order can still be approved if the money turns up.
- An approval cannot be undone on the site.

Test it first with the 10,000 VND package and real money.

The site does not notify you about new payments. Look at **Check payments** regularly.

### Later: automatic SePay crediting (off now)

The webhook is built and stays off until you set the secret `SEPAY_AUTO_CREDIT` to `on`.
To use it then: sign up at [sepay.vn](https://sepay.vn), add a webhook to
`https://videomcp.<your-subdomain>.workers.dev/api/webhooks/sepay` (incoming money only, JSON,
**HMAC-SHA256**), and add the secrets `SEPAY_WEBHOOK_SECRET` and `SEPAY_ACCOUNT`. Check SePay's
current free limits and supported banks first. Transfers it could not credit are listed by:

```sql
SELECT * FROM bank_transactions WHERE outcome <> 'credited' ORDER BY received_at DESC;
```

## 7. Connect Claude

1. Open your site, sign in, and tap **Connect Claude** on the Dashboard. Copy the address.
   It looks like `https://videomcp.<your-subdomain>.workers.dev/mcp`.
2. In Chrome, open [claude.ai/customize/connectors](https://claude.ai/customize/connectors).
3. **Add → Add custom connector**, paste the address, **Continue**. Keep **OAuth** as the
   sign-in method, then **Add**.
4. Connect. Your site opens: sign in and tap **Allow**.
5. In a new chat, ask: "What is my VideoMCP Credit balance?"

Claude's free plan allows one custom connector. Add it on the web; it should then be
usable in the Claude Android app. Claude's menus can change.

## 8. Make yourself the admin

Register on your site, then run this in the Cloudflare D1 console with your email:

```sql
UPDATE users SET role = 'admin' WHERE email = 'you@example.com';
```

Reload the site. The Dashboard now has **Check payments**, **Voice setup** and
**VPS readiness**. Admin accounts are not counted as
customers, so do not use this account to measure real sales.

## 9. Fill the voice library

The library is **empty** until you fill it. Do step 8 first. Then open **Dashboard → Voice
setup**.

**Piper (free, made on the buyer's phone).**

1. Tap **Sync** beside Piper.
2. Voices stay hidden until you switch a model on. Read its licence note first. Many Piper
   models were trained starting from the Lessac voice, whose recordings are licensed for
   research only. Whether that matters for your use is your decision; ask a lawyer if unsure.
3. The first use of a model downloads it to the phone (tens of MB).
4. Piper speech costs 0 Credits, because it runs on the user's own device.

**Google Cloud (paid).**

1. In Google Cloud, turn on **Cloud Text-to-Speech**, enable billing and create an API key
   restricted to that API. Set a budget alert.
2. Add the key to the Worker as the Secret `GOOGLE_TTS_API_KEY`.
3. Tap **Sync** beside Google Cloud.

**FPT.AI (Vietnamese, paid).**

1. Get a text-to-speech key at [fpt.ai](https://fpt.ai) and add it as `FPT_TTS_API_KEY`.
2. Tap **Sync**, then check FPT's terms allow you to sell the audio before switching it on.

**Gemini (acts the emotion tags; has a free tier).**

1. Open [aistudio.google.com](https://aistudio.google.com), sign in and create an API key.
   You must be 18 or older.
2. In Cloudflare add it to the Worker as the Secret `GEMINI_API_KEY`.
3. Tap **Sync** beside Gemini on the Voice setup page.
4. On the free tier Google may use the text and audio to improve its products, limits the
   requests per day, and does not allow serving people in the EEA, the UK or Switzerland.
   Enabling billing for the key changes that; check Google's current terms and prices.

Gemini voices are paid with Purchased Credits on your site even while Google charges you
nothing. To try one yourself, make a top-up order and approve it.

## Emotion tags

Words in square brackets set the feeling until the next tag, in English or Vietnamese:
`[happy] [excited] [sad] [angry] [calm] [serious] [whisper] [neutral]`, or
`[vui] [hào hứng] [buồn] [giận] [nhẹ nhàng] [nghiêm túc] [thì thầm] [bình thường]`.
Sounds and silence: `[pause] [long pause] [laugh] [sigh]` or
`[nghỉ] [nghỉ dài] [cười] [thở dài]`. **Auto tag** adds them from simple word and
punctuation rules; check what it added.

| Voice | What a tag does |
| --- | --- |
| Gemini | The voice acts the feeling and makes the sounds |
| Piper | Speed, pitch, volume and pauses change; it does not act |
| Google Cloud | Speed, pitch, volume and pauses (SSML); the markup counts toward the price |
| FPT.AI | Tags are removed |

If a Sync fails with error 1102 (the free plan's CPU limit), tap it once more. If it keeps
failing, tell Claude.

Every paid voice sample and every paid generation costs you money at the provider. Samples are
made once per voice and then reused.

## 10. Server (VPS) policy

**Do not rent or buy a server yet.** This version cannot use one: rendering is switched off
and the render worker arrives in phase 7. Video upload and transcripts do not need a server.

The rule: get a server only after **4 to 5 consecutive months** averaging about **20 to 40
paying customers**, with recurring revenue, real render demand, known operating costs, and
cash set aside for **2 to 3 months** of server cost. One good month, even with 40
customers, is not enough. The exact conditions are in
[PROJECT_MANIFEST.md](../PROJECT_MANIFEST.md#vps-acquisition-policy).

Once a month, on **VPS readiness**:

1. Record what the service cost in the month just ended (enter 0 if nothing).
2. Record the cash you have set aside for a server.
3. Read the conditions.

"All conditions are met" is **advice only**. **Record approval** saves your decision and
the figures you saw. It buys nothing and does not switch rendering on. You would still
choose and pay for the server yourself.

## 11. Video upload, transcripts and key frames

Until a file store is set up, the site works and the **Videos** tab says upload is not
switched on. Use **Backblaze B2** (11a) or **Cloudflare R2** (11b).

Transcripts need no setup with either one.

### 11a. Backblaze B2

On 29 December 2026 Backblaze's pages said: no card to sign up, the first 10 GB stored free,
then USD 6.95 per TB a month, and downloads free up to three times what you store. The site
stops accepting uploads at 9 GB. Check the current terms, and look at **Caps & Alerts** in
your account.

1. Create a B2 account. You pick a **region** now and cannot change it later. For people in
   Vietnam, take US West.
2. **Buckets → Create a Bucket**. Keep it **Private** and leave **Object Lock** off.
3. On the bucket, open **Lifecycle Settings** and choose **Keep only the last version**. This
   is a second safety net; the site already removes every version when it deletes.
4. **Application Keys → Add a New Application Key**. Allow that one bucket, **Read and
   Write**. Copy the `keyID` and the `applicationKey`: the key is shown once. Do not use the
   master key; it does not work here.
5. Cloudflare → your Worker → **Settings → Variables and Secrets**. Add six entries, each of
   type **Secret** (a plain variable would be removed by the next deploy):

   | Name | Value |
   | --- | --- |
   | `STORAGE_PROVIDER` | `b2` |
   | `B2_ENDPOINT` | The bucket's endpoint, such as `https://s3.us-west-004.backblazeb2.com` |
   | `B2_REGION` | The middle part of the endpoint, such as `us-west-004` |
   | `B2_BUCKET` | The bucket's name |
   | `B2_KEY_ID` | The `keyID` |
   | `B2_APPLICATION_KEY` | The `applicationKey` |

   Never put these in a file on GitHub, and do not send them to anyone, Claude included.
6. After the deploy, open **Dashboard → Video storage → Test storage**. Every line must show
   ✓. A line with ✗ says why.
7. Open **Videos**, upload a clip, play it and move along the time bar, tap **Transcribe** and
   **Save key frames**, then delete it. The bucket should be empty again. Then try one large
   video, close to 300 MB.

Do not change `B2_BUCKET` or `B2_ENDPOINT` while videos are stored: the site would look in the
new bucket, and the old files would stay behind. Delete the videos first.

Each storage test writes one `SignatureDoesNotMatch` line to the Worker's logs. That is the
check that a wrong key is refused.

### 11b. Cloudflare R2

Leave `STORAGE_PROVIDER` unset, or set it to `r2`.

**Read first.** Turning on R2 asks for a payment card, and Cloudflare may check the card with
a small temporary hold. R2 is free up to 10 GB stored, 1 million writes and 10 million reads a
month. Above that Cloudflare charges the card, and R2 has no spending limit that you can set.
The site stops accepting uploads at 9 GB. Check R2's current terms before you enter the card.

1. Cloudflare dashboard → **Storage & Databases → R2 object storage** → turn it on.
2. **Create bucket**, name it `videomcp-media`, keep the **Standard** class. Do not make it
   public: the site serves the files itself.
3. Open the bucket → **Settings → Object lifecycle rules** → add a rule that deletes objects
   **8 days** after upload. This is a second safety net; the site already deletes after 7.
4. Open the Worker → **Settings → Build** → add a **build variable** `R2_BUCKET` with the value
   `videomcp-media`.
5. Retry the last build (or make any small edit on GitHub). The deploy log must not say
   `R2_BUCKET is not set`.

### Changing from R2 to B2

Each video remembers which store holds it. After the switch, new videos go to B2, and the ones
already in R2 stay there: they play, and are deleted on time, as long as `R2_BUCKET` stays
set. Nothing is copied or moved. Remove `R2_BUCKET` only when the last R2 video is gone, at
most 7 days later.

### Limits

Transcripts use Cloudflare Workers AI (Whisper), which is part of the deploy. On the free
plan it stops at a daily allowance, about 200 minutes of sound for the whole site,
and starts again at 07:00 Vietnam time. One person can use 45 minutes a day.

Limits you can change in the D1 console:

```sql
UPDATE app_settings SET value = 7 WHERE key = 'media_retention_days';        -- days kept
UPDATE app_settings SET value = 1000000000 WHERE key = 'storage_free_bytes';  -- per person
UPDATE app_settings SET value = 9000000000 WHERE key = 'storage_total_bytes'; -- whole site
UPDATE app_settings SET value = 2700 WHERE key = 'transcribe_user_daily_seconds';
```

A new number of days applies to videos uploaded after the change. If you keep files longer
than 7 days on R2, lengthen the bucket's lifecycle rule too.

**Selling extra storage** is off. To start: **Dashboard → Video storage → Start selling at
these prices**. See [pricing](PRICING.md#video-storage).

## 12. Admin tools

**Dashboard → Users** (admin only):

- Search accounts by email or name.
- **Change Credits** adds or removes bought Credits, with a reason. Use it to fix a wrong or
  double transfer.
- **Suspend** signs the person out, disconnects Claude and blocks sign-in. **Restore** lets
  them sign in again.
- **Password reset link** is for someone who forgot their password. Check that it is really
  them before you make it, and send it only to them. Anyone with the link can set the
  password. It works once, for an hour.

Admin accounts cannot be suspended or reset here. Keep your own password safe.

## Staying at 0 VND

The website and Claude connection use Cloudflare Workers, D1 and static files, which have
free plans (Workers Free: 100,000 requests a day, 10 ms of CPU per request). Do not upgrade
to a paid plan unless you decide to. When a free limit is reached, requests fail until it
resets. File storage is billed by its own provider (step 11): B2 and R2 are free up to 10 GB,
R2 asks for a card, and both charge above their free amounts.
Google Cloud and FPT.AI bill you for speech above their free allowances, so voices are not
free to run unless you offer only Piper.

## Updating in later phases

Upload the new ZIP to the top of the repository. The workflow unpacks it. Cloudflare
should then build again by itself and add any new database tables. Check `/api/health`
after. If it does not, make any small edit to `README.md` on GitHub to trigger a build.

## Problems

| What you see | What to do |
| --- | --- |
| Someone forgot their password | **Dashboard → Users** → their account → **Password reset link**. |
| `Set the D1_DATABASE_ID build variable` | Add it under the Worker's **build** settings, not runtime secrets. |
| Authorization error at the D1 migration step | Edit the build's API token in your Cloudflare profile and add **D1: Edit**. Retry. |
| `"authConfigured": false` | `AUTH_PEPPER` is missing or shorter than 32 characters. |
| `"database": false` | Migrations did not run. Check the deploy log. |
| Claude cannot connect | The address must end in `/mcp`. Open `<your site>/.well-known/oauth-protected-resource/mcp`: it should show JSON. |
| "This connection request is not recognised" | Remove the connector in Claude and add it again. |
| "Video upload is not switched on yet" | **Dashboard → Video storage** names what is missing for B2. For R2, `R2_BUCKET` is missing from the **build** variables, or you have not built again since adding it. |
| Storage test: `SignatureDoesNotMatch` or `InvalidAccessKeyId` | `B2_KEY_ID` or `B2_APPLICATION_KEY` is wrong. Make a new application key and replace both. |
| Storage test: `AccessDenied` | The key is not **Read and Write**, is for another bucket, or a B2 cap is reached. |
| Storage test: `NoSuchBucket` or `Unreachable` | Check `B2_BUCKET` and `B2_ENDPOINT`. |
| Deploy fails naming R2 or the bucket | R2 is not turned on, the bucket name differs, or the build's API token lacks **Workers R2 Storage: Edit**. |
| Transcription "did not answer" again and again | Open the Worker's **Logs** and send Claude the line that starts `speech to text`. |
| Workflow cannot push | Repository **Settings → Actions → General → Workflow permissions** → allow read and write. |

## Local development (computer only)

```sh
npm install
cp .dev.vars.example .dev.vars   # then edit AUTH_PEPPER
npm run dev
```

Workers AI has no local copy: `npm run dev` asks you to sign in to Cloudflare. Video upload
stays off locally unless you put B2 values in `.dev.vars` or add the R2 binding to
`wrangler.jsonc` yourself.
