# Portal login → `mzo_insight.portal_users`

Replaces the Google Sheet as the **source of truth** for MZO portal Username/PIN login.

## Steps

1. **SQL Editor** — run [`create_mzo_insight_portal_users.sql`](create_mzo_insight_portal_users.sql)  
   (schema `mzo_insight` must already be in **Exposed schemas**)

2. **Import once from the old sheet** (local terminal):
   ```bash
   npm run migrate:portal-users
   ```
   Re-import wipe: `FORCE=1 npm run migrate:portal-users`

3. **Deploy** server changes — `/api/login` and admin user CRUD read/write Supabase only.

To copy live `portal_users` into the **new** insight project without switching production, see [`README_STOCK_SUPABASE.md`](README_STOCK_SUPABASE.md) (`npm run copy:insight`). Leave `insightLive` false until that copy is checked.

## Oracle VM login store

The browser still posts to Vercel `/api/login`. Vercel checks the PIN against the VM when `LOGIN_USE_VM=1`.

1. Deploy `vm/portal_login_vm.js` and the updated `vm/stock_allotment_vm.js` / Caddy / service files to the Oracle VM. Restart the stock VM service. Caddy must proxy `/api/login-vm/*` to `127.0.0.1:3817`.
2. From a machine that can reach the VM URL:
   ```bash
   npm run copy:login-vm
   ```
   The script now reads the live login project (`insightUrl` in `data/supabase_config.json`), merges with the VM (keeps PINs changed on the VM later), prints counts only, and is a dry run until `APPLY=1`. If the Supabase API is restricted, export `portal_users` to CSV and use `SOURCE_CSV=<file>`. It saves the VM list to `~/mzo_login_backups` first. The old project has stale PINs and is used only with `ALLOW_OLD_SOURCE=1`.
3. Set Vercel `LOGIN_USE_VM=1`. Keep the existing `STOCK_ALLOTMENT_VM_URL` and `STOCK_ALLOTMENT_VM_SECRET`. Optional overrides: `LOGIN_VM_URL`, `LOGIN_VM_SECRET`.
4. Deploy `server.js` to the existing Vercel project. Do not move the login page off Vercel.

Admin create/update/delete write the VM store first, then try the current Supabase project.

## Notes

- Admin UI (`admin_users.html`) keeps working; create/update/delete persist to `portal_users`.
- Google Sheet is no longer used for live login after deploy.
- Power Map tables and SI `prioritySI` data are untouched.
- Priority SI Works auth uses portal fields `si_autho` / `si_divisions` (run `alter_portal_users_si_auth.sql` if the table already exists).
- Legacy SI PIN table can be removed with `drop_si_user_access.sql`.
- Important Sheets unbilled months: run `create_important_unbilled_months.sql` (admins manage via page Manage button).
- Grant non-admin Manage access with `sheets_autho` (run `alter_portal_users_sheets_auth.sql`, set in Admin → Sheets Manage Access).
- Defective meter CSV upload: run `alter_portal_users_defective_upload_auth.sql`, then Admin → **Def. meter upload**.
