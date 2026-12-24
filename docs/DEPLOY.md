# Deploy VideoMCP from an Android phone

You need a GitHub account and a Cloudflare account. Use Chrome, not the GitHub app.
If a button is missing, turn on **Desktop site** in Chrome's menu. Dashboard labels
can change slightly over time.

## 1. Put the code on GitHub

1. Create a new repository named `videomcp` and tick **Add a README**.
2. **Add file → Create new file**. As the name, type `.github/workflows/unpack.yml`
   (the slashes create folders). Paste the contents of `unpack.yml` and commit.
3. **Add file → Upload files**, choose `videomcp-phase3.zip`, commit.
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

## 6. Take payments with SePay

Skip this and the site works without top-ups.

1. Sign up at [sepay.vn](https://sepay.vn) and connect a bank account, ideally one used
   only for this. The free plan covers 50 transactions a month and these banks:
   Vietcombank, VPBank, ACB, Sacombank, VietinBank, MBBank, BIDV, MSB, TPBank,
   KienLongBank, ShinhanBank, OCB.
2. For OCB, KienLongBank, MSB, or a personal BIDV account, create a **virtual account** in
   SePay and use that number below.
3. In SePay, add a webhook:
   - URL: `https://videomcp.<your-subdomain>.workers.dev/api/webhooks/sepay`
   - Incoming money only, content type **JSON**
   - Authentication: **HMAC-SHA256**. Copy its secret key.
   - Turn on automatic retry if the form offers it.
4. In Cloudflare, add these four as type **Secret** (a plain text variable is erased on the
   next deploy):

| Name | Value |
| --- | --- |
| `SEPAY_WEBHOOK_SECRET` | The secret key from step 3 |
| `SEPAY_ACCOUNT` | Account or virtual account number |
| `SEPAY_BANK` | Short bank name used by vietqr.app, for example `Vietcombank` |
| `SEPAY_ACCOUNT_NAME` | Account holder, without accents |

5. **Test with real money.** Buy the 10,000 VND package and transfer it. The page should
   say "Payment received". If not, open the webhook log in SePay: 401 means the secret
   does not match; 503 means a secret is missing.

Transfers that could not be credited (wrong amount, missing note, paid twice) are listed by
this query in the D1 console. Refund them from your bank.

```sql
SELECT * FROM bank_transactions WHERE outcome <> 'credited' ORDER BY received_at DESC;
```

## Updating in later phases

Upload the new ZIP to the top of the repository. The workflow unpacks it. Cloudflare
should then build again by itself and add any new database tables. Check `/api/health` after. If it does not, make any small edit to
`README.md` on GitHub to trigger a build.

## Problems

| What you see | What to do |
| --- | --- |
| `Set the D1_DATABASE_ID build variable` | Add it under the Worker's **build** settings, not runtime secrets. |
| Authorization error at the D1 migration step | Edit the build's API token in your Cloudflare profile and add **D1: Edit**. Retry. |
| `"authConfigured": false` | `AUTH_PEPPER` is missing or shorter than 32 characters. |
| `"database": false` | Migrations did not run. Check the deploy log. |
| Workflow cannot push | Repository **Settings → Actions → General → Workflow permissions** → allow read and write. |

## Local development (computer only)

```sh
npm install
cp .dev.vars.example .dev.vars   # then edit AUTH_PEPPER
npm run dev
```
