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

Invitations, email confirmations, and manager-assisted password resets use the
**Open email app** link to create a draft in the device's default mail
application. Review and send the draft yourself; opening a draft does not send
it. System administrators can request their own password-reset link, which is
sent directly by SMTP when SMTP is configured. When the application is being
accessed locally without SMTP, it opens a draft addressed to the
administrator's own email. This fallback is limited to loopback access so a
remote requester cannot receive the reset token in the browser response. Set
`SMTP_HOST`, `SMTP_PORT`,
`SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `MAIL_FROM` in the environment
or `med_connect.env`; keep credentials private. `SMTP_USER` and
`SMTP_PASSWORD` may both be omitted for a trusted relay. Configure
`APP_BASE_URL` if reset links need a URL other than the default local address.
Use `SMTP_SECURE=true` with implicit TLS (commonly port 465), or
`SMTP_SECURE=false` with STARTTLS (commonly port 587).
Recovery and invitation tokens are single-use and expire automatically.

Forgot-password requests for staff and managers open an email draft to an
active system administrator and do not include a reset token. The
administrator must sign in, open Staff accounts, and create the reset draft.
That draft is addressed to the administrator, who sends it to their own inbox,
opens the link, and sets a new password for the staff member. Share that
password through a trusted channel. A system administrator's own reset request
is delivered directly to their account email when SMTP is configured; recent
requests are rate-limited.

The manager can manage inventory and accounts and can see patients across
centres. Receptionists register patients and view patients and stock at their
assigned centre. Doctors can do the same, add doctor reports, and record
administered medication. A doctor visit deducts stock at that centre and adds
an inventory movement; medicines with no available stock are not offered in
the doctor form, and expired stock cannot be issued. Staff cannot receive,
adjust, or transfer stock.

The Stock & inventory page has an Expired filter. When new stock is added to a
centre that has an expired balance for the same medicine, MedTrack retains the
old lot and records an expiry movement before starting a fresh active balance.
Managers can review quarantined lots in the **Expired medicines** tab, scoped
to their assigned centre; the system administrator can review all centres.
Quarantined expired lots are not available for dispensing or transfer. Expiry
dates entered as calendar dates remain valid through that date.

The current inventory model keeps one active expiry date per centre and
medicine, rather than a full batch ledger. If an earlier version already
combined multiple deliveries under an expired date, the system cannot infer
how much of that existing balance came from each delivery; on the next
replenishment it quarantines the full recorded balance rather than treating
unknown units as valid.

Managers can create supplier-order and inter-centre transfer requests from
**Requests**. Supplier orders are saved as pending with a dated status history
and open an email draft for review. Transfer requests are routed inside MedTrack
to active managers assigned to the destination centre; they appear in the
**Centre transfer inbox & progress** section for approval or rejection. The
requesting centre can follow progress and mark an in-progress transfer complete.
No transfer email is sent. Managers invited through Staff accounts must be
assigned to a health centre for this routing; existing manager accounts can be
assigned from Staff accounts. The initial manager remains the system-wide
administrator. Incoming transfer requests refresh automatically while the
manager is signed in. Request status changes do not adjust inventory. Record
actual supplier deliveries with **Receive delivery** and completed stock
movements with **Transfer stock**.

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
