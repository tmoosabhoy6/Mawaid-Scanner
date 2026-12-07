# Cloudflare free deployment

One Worker serves the printing/admin app at `/` and the gate app at `/scanner`. One D1 database makes admissions consistent across all four phones. No paid Render service, custom domain, R2 bucket or browser-rendering service is required.

The pinned official `cf` CLI and Vite plugin are beta releases. This project uses `cloudflare.config.ts`; do not generate a separate Wrangler configuration.

## Connected Git builds

The connected Worker is `mawaid-scanner` and its shared database is `mawayid-karbala` (the database keeps its original name; renaming it would create a different, empty database). Cloudflare's Git build settings must use:

- Branch: `main`
- Root directory: `/`
- Build command: `npm run build:cloudflare`
- Deploy command: `npx cf deploy --mode production --prebuilt`

The default `npx wrangler deploy` does not read this project's `cloudflare.config.ts`. Runtime secrets belong in the Worker's Variables and Secrets settings, not in the public repository. The database UUID in the committed configuration is public configuration, not a credential.

## Publish

Use Node 24 or newer. Connect the installed Cloudflare plugin to the intended account, or authenticate the CLI on a computer with access to Cloudflare:

```sh
npm ci
npx cf auth login
npx cf auth whoami
npx cf d1 list --name mawayid-karbala
```

Reuse an existing database with that name. If none exists, create it once:

```sh
npx cf d1 create --name mawayid-karbala
```

Copy the returned database UUID into the `DB` binding in `cloudflare.config.ts`, as `bindings.d1({id:'THE_RETURNED_UUID',name:'mawayid-karbala'})`. Do not invent an ID or create another database on each deployment. The existing account's observed UUID is already recorded. Check that `mawaid-scanner` is the intended Worker before deploying to that name.

Apply the migrations to that exact database UUID before publishing:

```sh
npx cf d1 migrations apply THE_RETURNED_UUID --dir cloudflare/migrations
```

Run the same command again whenever a new file appears in `cloudflare/migrations`; it applies only the files not yet applied. Deploying does not apply migrations. `0002_optional_tour_id_its_safari.sql` makes tour IDs optional, adds ITS and Safari cards, and stops per-meal admission records. It rebuilds the tours, people, cards and admissions tables in one transaction, keeping every row. Export the database first (see below). Scanning keeps working before and after it, but adding tours and Safari cards needs it. `0003_safari_print_log.sql` only adds a table, so Safari sticker jobs appear in Print log. `0005_extensions_offline_scans.sql` adds an offline flag on scan records, an index on departure and a stay-extensions table (extending stays has since been removed; the table only keeps its history); it is additive, but the code that uses it needs it, so apply it before deploying. `0006_scanner_gates.sql` adds the scanner (men's or women's) to each scan record; it is additive (earlier scans keep no scanner), but scanning needs it, so apply it before deploying. `0007_shared_tour_id.sql` adds `shared_tour_id` to tours, for stays added under a tour ID already in the app; it is additive (every earlier tour keeps it empty), but Add tour needs it, so apply it before deploying. `0008_card_numbers.sql` adds each person's card number (printed under the QR) and the number typed at the gate to each scan record, with an index for looking numbers up and a trigger that refuses a duplicate number; it numbers people printed earlier by their person number and changes nothing else, but printing and scanning need it, so apply it before deploying. `0009_tour_number_entry.sql` lets the gate type a tour number for a card with no number: it marks meals counted that way (and their scans) and changes the admission trigger so such a meal moves to another guest of the tour when the guest's own card is scanned; scanning needs it, so apply it before deploying. `0010_meal_plan_group_cards.sql` adds the `meal_plans` table (one thaal-count plan per tour ID), an index on `shared_tour_id`, the group-card flag on cards and the number of meals counted (`guests`) on scans and admissions, and recreates the admission and daily-count triggers to count a group card's meals; it changes no existing row, but scanning and printing need it, so apply it before deploying.

Prepare a private, git-ignored `.dev.vars` file. Use distinct random values for both entries; there is no default password:

```dotenv
ADMIN_PASSWORD=YOUR_RANDOM_ADMIN_PASSWORD_AT_LEAST_12_CHARACTERS
SYNC_TOKEN=YOUR_SEPARATE_RANDOM_TOKEN_AT_LEAST_32_CHARACTERS
```

To use each tour's actual Karbala arrival day from NKERP (see the main README), also add the NKERP account the Karbala Ziyarat work uses, as two more secrets:

```dotenv
NKERP_LOGIN_ID=YOUR_NKERP_LOGIN_ID
NKERP_PASSWORD=YOUR_NKERP_PASSWORD
```

Keep a private copy in your password manager. The sync token also encrypts unfinished label manifests and the kept NKERP session; finish pending PDFs before rotating it. Upload the secrets with the deployment:

```sh
npm run build:cloudflare
npx cf deploy --mode production --dry-run --prebuilt
npx cf deploy --mode production --prebuilt --secrets-file .dev.vars
```

Use the actual `workers.dev` URL returned by deployment. Check `/api/health`, then sign in at `/` with the admin password. `/scanner` opens without a password. Do not publish test passwords or send credentials to GitHub. Keep the account on the free plan unless you deliberately choose to upgrade.

## Printing and recovery

PDF generation runs on the printing computer to avoid the free Worker's 10 ms CPU limit. The Worker allocates cards and saves an encrypted recovery manifest; the browser generates and uploads a PDF before QZ Tray receives the print job. Print jobs contain at most 100 labels and continue in batches for larger groups. There is no lifetime lost-card replacement cap.

If PDF generation or upload is interrupted, open **Print log → Finish PDF**, then **Print PDF**. This reuses the issued QR codes. An allocation retry also reuses its request key. Do not add the tour again merely because a printer was offline. Saved PDFs cannot be overwritten by an upload retry.

Install the Zebra ZD220D driver and QZ Tray on the printing computer. Confirm the actual driver queue name in Settings and the **76.2 × 50.8 mm (3 × 2 inch)** label stock. If stickers come out blank or keep feeding, use **Settings → Stop printing**, **Calibrate labels**, then **Print test sticker**. Physical alignment, QZ permission prompts and phone-camera scanning still require an on-site test.

## Tours sync

Follow the [separate ToursSync setup](../README.md#separate-tours-sync--preserve-the-existing-flatten-automation), using the deployed HTTPS origin and this deployment's `SYNC_TOKEN`. That setup adds its own function and trigger and leaves the existing flatten script and trigger untouched. Pehli Ziyarat is arrival, unless NKERP shows the tour reaching Karbala a day or two earlier (a 10-minute cron trigger reads it); actual departure is Wada plus one calendar day.

## Meal plan feed

A second cron trigger (`5-59/10 * * * *`, `MEAL_PLAN_CRON` in `cloudflare/worker.js`) reads the thaal count's meal plan feed, whose link is saved in Settings (D1 `settings` key `mealPlanSource`), and writes only the changed plans to `meal_plans`. The same read sets the PAX of current Sheet stays whose tour has a plan (never below the people printed), sets their dates to the plan's first and last meal days and, when any plan changed, asks the Sheet to sync again; the Sheet sync also takes the PAX and dates from `meal_plans`, and the NKERP read leaves the arrival of these stays alone. Each read is one request to the feed and runs in its own invocation, apart from the NKERP read. See the main README for the rules.

## Free-plan capacity and retention

The local Cloudflare runtime test creates 2,000 unique cards and accepts 6,000 meals through four concurrent clients. It verifies data consistency, not production CPU time or internet latency. Verify production invocation CPU and D1 usage in Cloudflare before the first full service.

Current free limits are 100,000 Worker requests/day, 10 ms CPU/invocation, 5 million D1 rows read/day, 100,000 rows written/day and 500 MB per D1 database (5 GB across the account). Index updates count toward writes. Four visible phones updating their offline card list once a minute all day use about 5,760 requests. Each update reads only the cards and meals added since the last one (a few rows), plus the current tours every ten minutes; a phone's first download of the day reads the cards of every current stay once. Add up to 6,000 accepted scans and administrative work. Duplicate scans and retries also count. Hidden scanner tabs pause status requests; desktop pages load on demand. Unchanged five-minute sync snapshots skip tour queries as well as tour writes. Tours use indexed person/card joins, the scan log uses an indexed date filter, and Daily scan summary reads one stored counter row. Counter and admission updates are atomic with each successful scan. The free limits still apply: scan attempts, card issuance, indexes, archives and other apps in the account all share the allowances.

Saved PDFs, encrypted pending jobs, cards, indexes and scan history all consume storage. Settings displays database usage and offers **Archive & clear** and **Delete without archiving** (see the [main README](../README.md#storage-archive-and-clear)). Nothing is deleted automatically. Clearing removes scan records and meals served dated before a chosen date, never today's, and the PDFs of stays that have departed. It runs in bounded chunks and stops after 40,000 rows written per UTC day, leaving the rest of the 100,000 daily free writes for scanning. Freed pages are reused by new records. Check Cloudflare's usage dashboard regularly.

Use D1's database export in the Cloudflare dashboard before schema changes and for regular off-site backups. Protect exports because they contain recoverable label PDFs. The in-app archive is a readable record, not a restorable backup. A new database must not be substituted for the current one during live service.

Quota references: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
