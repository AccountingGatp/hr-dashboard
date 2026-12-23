# Aetius HR Dashboard — Vercel edition (1.2.0)

Existing React / Express / MongoDB Atlas HR application, prepared for private GitHub deployment. Includes the HR workspace, employee directory, reviewed imports, calendar, reminder centre, reports, follow-ups, and audit log. No automatic scheduled messages are enabled.

## Deploy via GitHub and Vercel

1. Extract the ZIP and upload its **contents**, including dotfiles (.gitignore, .env.example, .vercelignore), package.json, package-lock.json, server.js and vercel.json, to a new **private** GitHub repository. Do not upload the original RAR, original .env, employee CSV, employee reports or node_modules.
2. In Vercel, Add New > Project > import that GitHub repository. Root directory: repository root. Framework: Express. Node.js 24.x. Install command: `npm ci` (or leave the Vercel default). Build command: `npm run build` (already in vercel.json). Leave output directory at the framework default; there is no separate frontend/backend project to deploy. Fluid Compute is enabled. This is a business application; use a suitable commercial Vercel plan.
3. Before deploying, set the production environment variables below in Project > Settings > Environment Variables. Never put secret values in GitHub or in client code. Use a separate database and SMTP account for Preview if needed; do not grant preview deployments production HR data.
4. In MongoDB Atlas, allow the Vercel backend to connect (prefer a restricted/static outbound IP or private networking when available). Make sure the database user has read/write and index creation rights on the specified database. Keep the Atlas user limited to the HR database and rotate old credentials if exposed. Reuse the original database URI and database name to retain the already-stored employee roster, settings and all existing report history. For an empty new database, see the private roster import instructions below.
5. Deploy, open the URL, sign in and test with a sample file and send a test email to your own HR address. Do not send live reminders until you verify the data/recipients. Use Vercel Deployment Protection or company access controls if available in addition to app login.

## Environment variables

Copy actual secret values privately from your original .env (or from newly rotated credentials). These are server-only values; none need a public prefix.

| Variable | Value / instructions | Required |
|---|---|---|
| MONGODB_URI | Existing Atlas connection string, or a newly rotated one targeting the same cluster | Yes |
| MONGODB_DB | hubstaff_hr (original database name) | Yes |
| SMTP_HOST | smtp.gmail.com | For email |
| SMTP_PORT | 465 | For email |
| SMTP_SECURE | true | For Gmail port 465 |
| SMTP_USER | Existing HR sender's Gmail / Workspace email address from the original .env | For email |
| SMTP_PASS | Google app password, not the normal Gmail login | For email |
| MAIL_FROM | Existing MAIL_FROM (or the same email as SMTP_USER) | Optional |
| MAIL_CC | Existing CC setting, or omit if not required | Optional |
| ADMIN_USER | hr-admin (recommended new username) | Yes |
| ADMIN_PASS | Choose your HR sign-in password (non-empty; a unique strong password is recommended) | Yes |
| SESSION_SECRET | Generate 32 random bytes encoded as 64 hex characters; keep this constant across deployments | Yes |
| SESSION_HOURS | 12 | Optional |
| ACTIVITY_THRESHOLD | 40 | Optional, initial DB setting |
| HOURS_THRESHOLD | 8.5 | Optional, initial DB setting |
| REPORT_TIMEZONE | Asia/Kolkata | Optional, for date fallback if there is no date in the export |
| PORT | 4000 | Local only; do not add to Vercel |

Generate SESSION_SECRET in a private terminal:
```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```
Copy the generated value to Vercel as a Secret. Do not publish it. Set MONGODB_URI, SMTP_PASS, ADMIN_PASS and SESSION_SECRET as secret environment variables. Redeploy after changes.

Existing settings in the database take precedence over threshold and CC defaults; use the app to edit them. ADMIN_PASS is used only to create the configured account or replace the original local default password; if the configured username already has a different password, the password saved in the database is kept. Use a new ADMIN_USER to guarantee the chosen new password on first access, and use that account to log in. Only the configured account is accepted. Rotate SESSION_SECRET to invalidate previously issued sessions.

## Preserve the employee roster

If you connect to the same existing Atlas database, no migration is needed: the application reads the saved employees, days, rules and mail history. The original employee CSV was deliberately excluded from this ZIP to protect personnel information.

For a new database or if the original roster was not previously loaded:
- Locally, extract the original RAR and copy its `seed/initial-members.csv` into the new project's `seed/` folder; never commit it.
- Create a local private .env based on .env.example (gitignored) targeting the intended database; run `npm ci`, then `node seed-now.js`. The script adds missing people and fills blank email addresses. Add `--flags` only if you want to overwrite existing exclusion settings using the CSV. This is a one-time admin operation; do not run it on the serverless runtime.
- HR can add or update employees in Employees. For each unmatched import name, HR must choose **Add employee** (creates a pending verification record on save) or **Don’t add** (keeps the tracking row unmatched without creating an employee). Unmatched or pending employees cannot receive reminders.
- Historical imports now use the same reviewed Import reports flow as daily files. The former direct CLI overwrite has been disabled to prevent unreviewed replacements.

## Uploads and sending

- CSV, XLS and XLSX uploads are parsed in memory, not in a deployment directory. Maximum upload size: 4 MiB. For larger multi-day exports, split by date into smaller files. Upload only trusted Hubstaff exports. The parsed daily records, not the uploaded files, are stored in MongoDB.
- Each bulk send is split into small sequential requests. Every reminder is claimed atomically in the database and its status saved immediately. Normal retries/concurrent sends will skip an already-sent or claimed reminder. Previously sent reminders cannot be resent through the normal queue; a confirmed failed reminder can be reviewed and retried. A corrected re-upload requires a signed preview, merges omitted rows, preserves sent statuses and follow-ups, and saves the prior report version before updating. It also rejects concurrent changes.
- SMTP and MongoDB do not provide a shared atomic transaction. If a request terminates after an SMTP attempt, the record is deliberately marked as requiring verification rather than automatically retrying. HR must verify deliveries against provider logs or the sent mailbox in Email centre > Verify. The UI waits at least ten minutes before allowing resolution, records the outcome and evidence, and does not retry uncertain sends automatically. Never clear a claim while a send is still running.
- A known SMTP rejection releases the claim and can be retried after correcting the email settings. Use Rules & email > SMTP test before employees are mailed.
- The app is intended for authorized HR users. Passwords are hashed; sessions use an HTTPS-only signed cookie in production. Use your company's access policies, manage the single configured HR login securely, and do not share employee report links with unauthorized personnel.

## Local development and verification

Node 24.x:
```sh
npm ci
npm run build
npm test
npm start
```
Make a private .env from the template for local use (never commit). Visit http://localhost:4000. For offline tests no live database or email password is necessary. Test coverage includes XLS/CSV/XLSX parsing, employee exclusions, two independent email queues, concurrent send claims, delivery uncertainty, corrected upload preservation, stable sessions, protected endpoints, local HTTP uploads and logout. Mock services are used; the production Atlas/SMTP connectivity must be verified after deployment.


## HR workspace 1.2

- Existing MongoDB collections remain compatible. Existing employee records lacking a status are treated as active. New unmatched imports become pending. No employee or report is permanently deleted through the app; deactivation and archival retain history.
- Configure the actual working weekdays and company holidays in Leave & holidays. All weekdays initially remain enabled to preserve the earlier reporting behaviour. Full-day leave blocks reminders; half-day leave adjusts hours, not the activity standard. The leaving date means the first non-working date.
- Global and per-type email switches and employee preferences are enforced on the backend. A draft, incomplete/current day, missing or invalid data, pending/inactive employee or archived report cannot be emailed. No scheduled sending, inbox synchronization or disciplinary action is enabled.
- Upload preview is mandatory. CSV numbers use decimal hours and percentage points by default; select explicit fractions if needed. Excel cells with duration and percentage formats are interpreted using their formats. Date formats are explicit, impossible dates rejected, multiple source names matched to one employee require review. Corrected uploads merge instead of dropping omitted rows. If a multi-date commit encounters a concurrent update, the result lists each saved/unsaved date; re-preview the unsaved dates.
- New imported rows store policy snapshots. Existing records created before this release lack historical threshold values, so they are labeled as legacy/current-rule evaluations; original measurements and sent status remain intact. Explicit calendar corrections may affect the daily evaluation. Historical missing-employee analysis is available when joining dates are recorded.
- Email approvals are tied to the recipient, work date, exact subject/body/CC and report upload version; eligibility is checked again immediately before claiming each message. SMTP acceptance is not proof of inbox delivery. Delivery attempts preserve recipient, message, provider message ID, outcome, actor and timestamp where available. Older sent records only retain their original status/date. Email delivery claims prevent normal duplicate sends. A reminder already in flight may finish if the global switch is turned off.
- Email responses and resolutions are recorded manually in Follow-ups, with 24-hour overdue tracking. Audit events record administrative actions; the report revisions and embedded mail events are authoritative, while secondary audit entries are best effort if the database becomes unavailable.
- Reports support date/department/manager/TL and review-status filters with XLSX export; export files larger than 4 MiB need a smaller date range. Follow-up reports are paginated.
- Future tracker integration: `src/lib/ingest.js` provides the common normalized row validation and matching layer (`normalizeDays`), with tracker IDs in employee profiles. No unauthenticated ingestion route, API secret or scheduled sync is enabled. Add a separately authenticated adapter after the tracker API contract is available. The ingestion adapter must pass ISO date, employee ID or external tracking ID, decimal hours, and percent activity. Use the same preview/commit path and data protection rules.
- Single configured admin login is unchanged. No new environment variables are required.

## Manual GATP Time Tracker integration (1.4.2)

HR Dashboard and tracker remain separate applications and databases. Open **Fetch Data → GATP Time Tracker**, select the work date, click **Fetch data**, review the inline preview and click **Add data** or **Overwrite data**. Switch to Upload a file for existing CSV/Excel imports. Confirmed tracker data is saved to HR reports immediately (no draft step). Current-day, incomplete, invalid, absent and unverified rows still cannot generate reminders. A tracker snapshot fetched before midnight IST is provisional: after that date passes, Reports and Email Centre show Refresh required until HR fetches and overwrites that day with fresh totals. Review data rows are visible in Email Centre with sending disabled; completed workdays alone do not validate stale data. Use Email Centre for manual preview and sending on a saved prior date; the Dashboard is navigation and report status only. Existing historical drafts can be marked saved in Manage Data. No scheduled job or email is triggered by the fetch.

- The server-only `GATP_TRACKER_READ_URL` must be configured in the production HR Vercel project as a sensitive variable. It uses a dedicated PostgreSQL integration login (not the tracker owner password or service-role key). If the pooler requires a custom CA, configure `GATP_TRACKER_CA` with the official [Supabase root CA](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) from Supabase’s Database Settings. TLS certificate and hostname verification remain enabled.
- `integration/hr-tracker-daily.sql` defines the read-only aggregate. `integration/hr-tracker-reader.sql` defines the private, restricted database function; a separately authorized `gatp_hr_reader` login is needed. No raw table grants, no new public endpoint, no change to Google sign-in or platform verification.
- One report date uses Asia/Kolkata boundaries. Manual and retained idle time count at zero activity; discarded idle is absent. Open, incomplete, and overlapping tracker data are flagged. The tracker aggregate returns employees with tracked time. After a successful fetch, expected HR employees with no returned time (or an explicit closed zero-time record) are saved as Absent with zero hours and no activity percentage. They are excluded from reminder eligibility and averages. Leave, holidays, pending/inactive employees, and known pre-employment dates are not marked absent. Absence is based on synchronized tracker data, not a determination of actual attendance. A failed connection is never treated as an empty result. Fetch and overwrite older saved tracker dates to record the new absence classification.
- Matching is by unique company email or consistent tracker UUID. A genuinely new tracker account has an explicit Add employee button in the fetch preview; this creates only an HR employee (pending verification) from the signed tracker identity and refreshes the same preview. Conflicting emails, tracker IDs, or names must be reviewed in Employees; no automatic roster changes.
- Active Hubstaff/file dates and tracker dates are deliberately not mixed or replaced by each other. An intentionally trashed HR date may be reactivated with a fresh tracker fetch; past versions and email history remain protected. Refreshes of tracker dates replace that date’s entire set of totals (never append). The preview shows the previous and current fetch times, and the Overwrite data action explicitly saves the new HR report. Stale previews are rejected. Prior revisions and email history are preserved. A draft cannot send reminders. The historical import remains available.

### Delete and restore HR reports

Delete in Reports & history → Manage Data → Active data moves only the saved HR copy to Trash. The dashboard excludes it, active report totals and exports exclude it, and reminders are blocked. Reports & history → Manage Data → Trash restores the saved copy. Alternatively, fetch fresh tracker data for that date and explicitly Overwrite data. This reactivates the date with the latest tracker snapshot and preserves previous versions and reminders. No operations write to the GATP Time Tracker database. File uploads for trashed dates require restoration first.

### Hubstaff Daily Report (date columns)

Upload the Daily Report export with Member, dated duration columns, Total worked and Activity. Each dated column is imported as its own day; the period total and activity percentage are not treated as daily measurements. Zero-time future placeholders are skipped; future recorded time is rejected. Explicit zero time on completed dates is absent (no reminder). Today is provisional until you upload the completed report. Activity is unavailable for these hours-only rows, so only eligible short-hours reminders may be reviewed. Existing tracker reports, reports in Trash, unresolved email claims, and reports with measured daily activity are protected. The preview lists these skipped dates. Use Time & activities for full daily activity.
