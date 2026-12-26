# InvizoCRM

InvizoCRM is an AI-powered CRM for real estate: its assistant answers buyers on your website, finds homes that fit, books viewings and valuations, and saves the lead.

Your team works with the same records: properties, people, calendar, deals and one inbox. It is free, open source and runs on your own server. The assistant starts once you connect an AI service of your choice.

![The Today page with example records: people who wait for an answer, viewings and tasks](docs/pictures/today.webp)

Version 0.1.0 is the first release. [CHANGELOG.md](CHANGELOG.md) lists what it does.

## Know this first

This is an early version. No agency has used it for its daily work yet.

- **Connections met stand-ins only.** Telnyx, ToSend, Resend, Google, Microsoft, IMAP, listing servers and portals were built from public documentation. Try each with a test account before you rely on it.
- **The assistant has not met a real AI service.** It passed its fixed set of questions with a stand-in. Try it with your own provider before you put it on your website.
- **The demo answers from a script, not from an AI.** It shows how a conversation runs, not how well an AI service answers.
- **Moving in was tried with invented files.** Keep your old system until you have compared the results.
- **The app is in English.** The website chat, help center and public pages come in eight more languages, translated by machine and not reviewed. That includes Arabic and its layout from right to left.
- **There is no calling.** Phone calls are not part of this version.

The [changelog](CHANGELOG.md) has the full list.

## Run it

You need Docker with Compose. No account at any outside service is needed. AI answers stay off until you add a provider in Settings.

```bash
git clone --branch v0.1.0 https://github.com/Invizo/invizocrm.git
cd invizocrm
./bin/setup
```

This writes `.env` with new random keys. Then start everything:

```bash
docker compose up -d --wait
```

The first start builds the app and takes a few minutes. Create the link for your admin account:

```bash
docker compose exec app pnpm setup:admin
```

Open the printed link. It works once and for 24 hours. If the text says an admin exists, sign in at http://localhost:4700 instead.

The first page asks for your agency's name, country and currency. To look around with something on the screen, add example records under Settings > Workspace. The same place removes them in one step and leaves your own records alone.

Emails go to a mail catcher at http://localhost:47825 and reach nobody until you set `SMTP_URL`.

## Settings

`.env` holds every setting, with a comment for each. The app names what is missing or wrong when it starts. Keep a copy of `ENCRYPTION_KEY`: without it, saved provider keys cannot be read again.

To use other ports, set `APP_PORT`, `DB_PORT`, `REDIS_PORT`, `STORAGE_PORT`, `MAIL_SMTP_PORT` or `MAIL_WEB_PORT` in `.env`, and change `APP_URL` and `STORAGE_PUBLIC_URL` to match.

## Put it online

The ports are open on your own machine only. To let others in:

1. Put a web server with HTTPS in front of the app and of the file storage, each with its own address, such as `crm.example.com` and `files.example.com`.
2. Let it set `X-Forwarded-For`. The app reads the last entry to limit repeated sign-in attempts and chat messages per visitor.
3. Set `APP_URL`, `STORAGE_PUBLIC_URL`, `SMTP_URL` and `MAIL_FROM` in `.env`, then run `docker compose up -d --wait` again.
4. [Make a backup](#back-up-and-restore) every day, and keep a copy of `.env` somewhere else.

People can connect their Google or Outlook calendar, once you have registered an app there. [Calendars](docs/calendars.md) says how. [Mailboxes](docs/mailboxes.md) does the same for their email, which also works with any IMAP mailbox. [Listing feeds](docs/listing-feeds.md) lists the formats homes can come in. [Moving in](docs/moving-in.md) explains how to bring your records over from HubSpot, EspoCRM or tables.

Portal enquiries, WhatsApp and text messages, and email through a service are set up under Settings. [Enquiries](docs/enquiries.md) explains the first. For WhatsApp, Google and Microsoft, apply early: [Approvals](docs/approvals.md) lists what each provider asks for.

A new installation sends nothing to anyone. [What data goes to others](docs/data-flows.md) lists every service you can turn on and what it receives.

Once an admin allows it, people can connect an AI app of their own, which then works with their rights. [Connecting an AI app](docs/ai-apps.md) says how.

## Run a public demo

Demo mode gives every visitor an example workspace of their own for a day. It needs a server that holds nothing else. [A public demo](docs/demo.md) says how.

## Back up and restore

```bash
./bin/backup
```

This saves the database and the stored files into a new folder under `backups/`. The app keeps running. `.env` is not in it, because it holds the keys that open the backup: keep it in a different place. Copy the folder to another machine, for example every night with `cron`.

To restore, install this version or a newer one, put the old `.env` in place, and run:

```bash
./bin/restore backups/2026-12-26-0300
docker compose up -d --wait
```

A backup goes into an empty installation only. Everyone signs in again. Messages that were waiting when the backup was made are cancelled, and nothing is sent until an admin turns sending on under Settings > Health. Make sure the old installation is off before that.

Try a restore on a second machine once. Only then do you know that your backup works.

To move a single workspace, an admin downloads it under Settings > Data. The other installation loads it with:

```bash
docker compose exec -T app pnpm -s workspace:load - < my-agency.tar.gz
```

## Update

[Make a backup](#back-up-and-restore) first, then:

```bash
docker compose build && docker compose up -d --wait
```

The database is updated before the new release starts. A release refuses to start on a database that a newer release has changed.

## Work on the code

You need Node.js 22.12 or newer and pnpm.

```bash
./bin/setup && pnpm install && pnpm services && pnpm db:deploy
```

```bash
pnpm dev
```

Background jobs run in a second terminal:

```bash
pnpm worker:dev
```

`pnpm test` runs the tests against a separate database. `pnpm check` runs lint, format, types, and the checks for secrets, licenses and foreign code. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

AGPL-3.0-or-later. Anyone may use, change and host InvizoCRM. Whoever hosts a changed version must share the changes. Packages and fonts from others are in [THIRD-PARTY.md](THIRD-PARTY.md).
