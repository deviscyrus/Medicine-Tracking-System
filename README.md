# Medicine Tracking System

The JavaScript application provides a local browser-based dashboard for
medicine catalogues, health centres, suppliers, stock, patient records, doctor
reports, medicine dispensing, deliveries, transfers, movement history, and
inventory reports. Its inventory chart shows every medicine, including
medicines with no recorded stock. The overview dashboard includes locally
served healthcare photos and does not rely on an external image host.

## Run

1. Install Node.js 16.20.1 or later.
2. Start MongoDB.
3. In this folder, run `npm install`.
4. Run `npm start` and open the printed local URL (default:
   `http://127.0.0.1:3000`).
5. On first visit, create the initial manager account. After that, only a
   manager can invite staff and assign a role and health centre.

The application reads `med_connect.env` if present. Environment variables take
precedence over that file: `MONGO_URI`, `MONGO_DATABASE`, `PORT`, and `HOST`.
The database defaults to `medicine_tracking_system_db`. Locally, the server
binds to `127.0.0.1`; on Render, it binds to `0.0.0.0` and uses Render's
assigned `PORT`. Render provides `RENDER_EXTERNAL_URL` for invitation and
recovery links; set `APP_BASE_URL` to override it when using a custom domain.

### Staff accounts and email

The application does not send email through SMTP. When an invitation,
password-reset link, or email confirmation is ready, use the **Open email app**
link to create a draft in the device's default mail application. Review and
send the draft yourself; opening a draft does not send it. Configure
`APP_BASE_URL` in `med_connect.env` only if email links need to use a URL other
than the default local address. Recovery and invitation tokens are single-use
and expire automatically.

Forgot-password requests open an email draft to an active manager and do not
include a reset token. The manager must sign in, open Staff accounts, and
create the reset draft. That draft is addressed to the manager, who sends it
to their own inbox, opens the link, and sets a new password for the staff
member. Share that password through a trusted channel. A manager who has
forgotten their password needs another active manager to create their reset
draft; if there is only one manager, a system administrator must restore
access.

The manager can manage inventory and accounts and can see patients across
centres. Receptionists register patients and view patients and stock at their
assigned centre. Doctors can do the same, add doctor reports, and record
administered medication. A doctor visit deducts stock at that centre and adds
an inventory movement; medicines with no available stock are not offered in
the doctor form, and expired stock cannot be issued. Staff cannot receive,
adjust, or transfer stock.

Passwords are stored as scrypt hashes. Session cookies are HttpOnly and
SameSite=Strict, with the Secure flag enabled for HTTPS URLs. On Render, set
`MONGO_URI` to a reachable hosted MongoDB database; the default localhost
database is only for local development, and startup exits before opening a
port if MongoDB is unreachable. Patient records contain sensitive health
information; restrict database access and backups accordingly.

MongoDB multi-document transactions require a replica set. CRUD and individual
document writes can still be used with a standalone MongoDB server, but
multi-document rollback is unavailable there.

## Check and test

- `npm run check` checks the server JavaScript syntax.
- `npm test` checks the data validation, inventory alerts, sample data, and
  embedded browser application.
