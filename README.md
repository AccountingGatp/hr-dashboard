# Hubstaff Efficiency Mailer — Vercel edition (1.1.0)

Existing React / Express / MongoDB Atlas HR application, prepared for private GitHub deployment. Current dashboard, uploads, date history, employee exclusions, templates, review and manual reminder sending are retained. No automatic scheduled messages are enabled.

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
- HR can also add employees and email addresses through the Team list and reports upload, which creates missing names with blank email addresses.
- Optional local historical import: `node import-history.js path/to/report.xlsx`. Existing dates are skipped unless --overwrite is explicitly passed; do not run imports while HR sends mail. Corrected reports retain prior mail records for matching names.

## Uploads and sending

- CSV, XLS and XLSX uploads are parsed in memory, not in a deployment directory. Maximum upload size: 4 MiB. For larger multi-day exports, split by date into smaller files. Upload only trusted Hubstaff exports. The parsed daily records, not the uploaded files, are stored in MongoDB.
- Each bulk send is split into small sequential requests. Every reminder is claimed atomically in the database and its status saved immediately. Normal retries/concurrent sends will skip an already-sent or claimed reminder. Explicit individual resend is still supported after review. A corrected re-upload preserves sent statuses and refuses to remove previously emailed names.
- SMTP and MongoDB do not provide a shared atomic transaction. If a request terminates after an SMTP attempt, the record is deliberately marked as requiring verification rather than automatically retrying. IT should verify delivery with the sender/recipient or provider logs before clearing the corresponding activityMailClaim or hoursMailClaim field on that report row in MongoDB. If delivery was confirmed, set the corresponding MailSent=true, MailSentAt=actual time, clear MailError and MailClaim, and set mailSent/mailSentAt. Otherwise clear the claim/error only after confirming no delivery. Never clear claims while a send is still running. The UI shows the verification message and blocks re-send/replacement until resolved.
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
