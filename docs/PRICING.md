# Credit pricing

Prices live in the `credit_rates` table. These are planning figures: **only rendering
has been timed**, and only on a test machine. Re-measure on the real server before launch.

## Assumptions

- 1 USD = 26,250 VND (Vietcombank selling rate, 12 December 2026).
- Lowest income per Credit: 150,000 VND / 21,000 = **7.14 VND** (largest package).
- Goal: each price is about **3 times** the variable cost at that lowest income, to cover
  idle time, failed jobs, free use and payment fees.
- Render server: 4 vCPU for about 1.2 million VND a month (Hetzner CPX32, EUR 35.49 plus
  IPv4; EUR to USD taken as about 1.15, not checked), busy 20% of the time. That is
  about 0.58 VND per core-second.
- Storage: Cloudflare R2, USD 0.015 per GB-month, rising to 0.0185 (from 1 January 2027 for
  new subscriptions, 15 March 2027 for older ones), no download fee. First 10 GB free.

**Measured** with FFmpeg x264 (preset medium, CRF 23, subtitles burned in) on 2 cores of an
Intel Xeon 2.1 GHz, using a synthetic noisy 20-second clip: 720p took 94 to 111
core-seconds per output minute, 1080p took 165 to 197.

## Prices

| Operation | Unit | Cost basis | Cost, VND | Credits | Free Credits? |
| --- | --- | --- | --- | --- | --- |
| 720p render | minute | ~100 core-s plus storage (measured) | 65 | 30 | yes |
| 1080p render | minute | ~200 core-s plus storage (measured) | 128 | 60 | yes |
| Transcription | minute | Workers AI Whisper, USD 0.0005/min | 14 | 6 | yes |
| Voice, open-source, on the server | 1,000 characters | ~60 core-s (estimate; not built) | 35 | 15 | yes |
| Voice, Piper on the user's device | 1,000 characters | no server cost | 0 | 0 | free |
| Voice, commercial | 1,000 characters | up to USD 4 per million | 105 | 45 | **no** |
| Voice, commercial HD | 1,000 characters | up to USD 30 per million | 788 | 330 | **no** |
| Scenes and keyframes, on the server | minute of source | ~8 core-s (estimate; not built) | 5 | 2 | yes |
| Key frames, on the person's phone | video | no server cost | 0 | 0 | free |
| Subtitle file | minute | almost nothing | ~0 | 1 | yes |
| Fast cut | job | storage and handling (estimate) | 25 | 10 | yes |
| Fast merge | job | storage and handling (estimate) | 35 | 15 | yes |

Gemini voices use the HD price. Google lists Gemini 3.8 Flash-Lite TTS at USD 12 per million
audio tokens from 2027 (25 tokens a second), with a free tier. At an assumed 12 characters of
speech a second that is about USD 25 per million characters; this rate was not measured.

Commercial voice costs are Google Cloud list prices as read in December 2026: Standard and
WaveNet USD 4 per million characters, Neural2 and Polyglot 16, Chirp3-HD 30. Studio (160) is
not offered. A voice costing between USD 4 and 30 belongs in the HD price. FPT.AI voices are
charged at the HD price; check what FPT bills you. Piper costs 0 Credits because the server
cannot charge for work done on the user's own phone.

## What 100 Daily Credits buy

A 60-second video from 3 minutes of footage: transcription 18, voice 15, subtitles 1,
720p render 30 = **64 Credits** (key frames are free on the phone). At 1080p it is 94. A buyer
pays about 450 to 640 VND for the 720p version.

## Video storage

Every account keeps up to **1 GB** (and 50 videos) free. Files are deleted **7 days** after
upload. The whole site stops at **9 GB**, inside the free 10 GB of Backblaze B2 or R2. Above
that, B2 costs less than half of the R2 figures below (USD 6.95 per TB a month, checked 29
December 2026).

Extra storage, **proposed and switched off** until the owner turns it on. Paid with Purchased
Credits only:

| Plan | Credits | Lowest income, VND | R2 cost if above the free 10 GB, VND |
| --- | --- | --- | --- |
| 1 GB more for 30 days | 150 | ~1,070 | ~490 |
| 3 GB more for 30 days | 400 | ~2,860 | ~1,460 |

At most half of the site's total (4.5 GB) can be sold, so free users keep the other half. To
sell more, raise `storage_total_bytes`; above 10 GB the storage provider charges the owner.
Change prices in the `storage_plans` table.

## What free use can cost you

- One free Credit costs at most about 2.5 VND to serve.
- One person using all 100 every day: about 7,500 VND a month.
- All free users together are capped by `daily_free_budget` (3,000 Credits a day):
  about **225,000 VND a month** at most.

## Fixed costs and break-even

| Item | Monthly |
| --- | --- |
| Render server (only once the VPS policy is met, see the manifest) | ~1.2 million VND |
| Cloudflare free plan (website and Claude connection) | 0 |
| Cloudflare Workers Paid, only if you choose to leave the free plan | USD 5 |
| Bank QR, approved by hand | 0 |
| SePay, only if automatic crediting is switched on | free to 50 transactions, then from 120,000 VND |

You need roughly **1.5 million VND of top-ups a month** (for example 50 of the 30,000 VND
package) before this makes money, whatever the per-Credit prices are. A cheaper server
(Hetzner CX33, EUR 8.49) was listed but could not be ordered in October 2026.

A server is not rented on break-even alone: the owner's policy asks for 4 to 5 steady months
and a cash reserve first. See [the policy](../PROJECT_MANIFEST.md#vps-acquisition-policy).

On a paid SePay plan a transaction costs about 670 VND, almost 7% of a 10,000 VND top-up.
Tax is not included in any figure here.

## Abuse limits

In place: commercial voices need Purchased Credits; 2,000 characters and 10 generations a
minute per user; samples made once per voice and rate limited; a shared daily ceiling on free use;
Daily Credits for only 3 new accounts per network per 30 days (others after a top-up);
optional invite code; sign-up, sign-in and order rate limits.

Uploads and transcripts: 300 MB and 15 minutes a video; 20 uploads and 10 transcript starts
an hour per person; 45 minutes of sound a day per person; automatic deletion after 7 days.
Workers AI's free allowance (about 200 minutes a day) is shared by the whole site and costs
nothing when it runs out: transcription just stops until the next day.

Still needed when render jobs exist: one running job per free account.

## Changing prices

Run in the Cloudflare D1 console:

```sql
UPDATE credit_rates SET credits = 40 WHERE operation = 'render_720p';
UPDATE app_settings SET value = 5000 WHERE key = 'daily_free_budget';
UPDATE credit_packages SET credits = 3300 WHERE id = 'p30';
```
