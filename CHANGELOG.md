# Changelog

What each release changes for the people who use it and for the people who run it. A release that needs more than the steps under "Update" in the [README](README.md) says so here.

## Unreleased

- The steps for an update now fetch the new code. Before, they built the version again that you already had. If you installed with `git clone --branch v0.1.0`, run `git switch main` once before you update.
- The app opens in light colors, also on a device set to dark. Dark and the device's setting stay a choice in the account menu.
- The start page of the demo says in three steps what to try and what each button opens.
- Every admin hears about a silent worker, also when a workspace is deleted at that moment.

## 0.1.0 (2026-12-26)

The first version of an AI-powered CRM for real estate. Its assistant answers buyers on the website, finds homes that fit, books viewings and valuations, and saves the lead. It is off until you connect an AI service. The CRM around it is free and open source, and holds:

**Records**
- Leads, contacts, companies, properties, requests, deals, offers, tasks and events, with saved views, filters, search, files and a history of every change.
- Import from CSV and Excel with a preview and undo, export, and merging of doubles.
- Requests of buyers and tenants matched with your properties, both ways.
- Public pages for published properties, and a page where owners book a valuation.
- Moving in from HubSpot, EspoCRM or tables of any software, with a trial run and undo.
- Listing feeds in both directions: RESO Web API, BLM, OpenImmo, REAXML, Kyero and CSV come in, published homes go out to portals and websites.
- The mechanism to publish homes straight to a portal, with a daily comparison of both sides. No real portal has accepted InvizoCRM yet, so none is offered. See docs/portals.md.
- The app watches its worker: when it falls silent, every admin is told.
- Enquiries from portals arrive by mailbox, forwarding address or interface and become leads. What cannot be read waits in a list.

**Sales and rentals**
- Pipelines for sales, purchases and rentals, offers with counter-offers, commission shared between agents.
- Calendar with working hours, free times with a gap between visits, and links to move or cancel an appointment.
- Personal and shared mailboxes through IMAP, Google or Microsoft, with conversations on the records they belong to, private messages, planned sending and undo.
- Two-way sync with Google and Outlook calendars, for each person.
- Today, a page made of widgets each person puts in order, starting with the people who wait for an answer.
- Results, a page with response times, sources, viewings, deals and a goal. Every number opens the list behind it. A summary can go out by email each month.
- Rules that wait, write, assign and create tasks when something happens, with a trial that sends nothing.
- Branches with their own area, hours and default.

**Public demo**
- Demo mode for a server of its own: every visitor gets a workspace with invented data beside an example website, deleted after a day. It sends nothing, stores no keys and refuses to start on a database with real workspaces. See docs/demo.md.

**Website chat, help center and chatbot**
- A shared inbox for one or more websites, answers by email, and a help center.
- A chatbot that answers from your own sources, finds homes and books viewings. It is off until you connect an AI service.
- WhatsApp and text messages in the same inbox, through your own Telnyx account.
- Email templates, and email through your server, ToSend, Resend or your own SMTP account.
- Chat flows you put together from steps, without writing code.

**People and access**
- Roles down to single fields, teams, two-step sign-in, company sign-in with OpenID Connect or LDAP, and session limits.

**For developers**
- An API for records, signed webhooks, and a server for AI apps that works with the rights of the person who connects it.

**Running it**
- Backup and restore of the installation, export and load of a single workspace, periods after which old data is removed, and a page that shows what stands still.
- Docker Compose with PostgreSQL, Valkey, S3-compatible storage and a mail catcher.
- Example records for an empty workspace, added and removed in one step.

**Known limits**
- No agency has used it for its daily work yet, and nobody outside the project has reviewed its security.
- The assistant passed its fixed set of questions with a stand-in. It was never tried with a real AI service.
- The public demo answers from a script, not from an AI.
- These connections were built from public documentation and tried against stand-ins, never with a real account: Telnyx, ToSend, Resend, Google, Microsoft, IMAP mailboxes, listing servers and portals. Try each with a test account before you rely on it.
- Moving in from HubSpot and EspoCRM, and the files BLM, OpenImmo, REAXML and Kyero, were tried with invented examples, not with a real export.
- The app itself, the monthly summary and the ready-made templates are in English. The website chat, the help center and the public pages also come in eight languages translated by machine. No native speaker has reviewed them, Arabic included.
- The checks for serious cases before the chatbot answers read English words. The check for private data works in any language.
- A Microsoft mailbox takes attachments up to 3 MB for each message. Reading an email here does not mark it as read in your mailbox.
- Deleting a workspace does not take its homes off a portal. Withdraw them first.
- Memory and disk needs were measured with a small example agency and ten visitors at a time. [The results](https://github.com/Invizo/invizocrm.com/tree/main/measure/results) cover servers from 2 to 8 GB.
- Phone calls are not part of this release.
