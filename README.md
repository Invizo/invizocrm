<p align="center">
  <a href="https://invizocrm.com"><img src="docs/pictures/icon.svg" width="88" height="88" alt="InvizoCRM"></a>
</p>

<h1 align="center">InvizoCRM, the open-source real estate CRM</h1>

<p align="center"><strong>Self-hosted with Docker, with an AI assistant for your website</strong></p>

<p align="center">
  The assistant answers buyers, finds homes that fit, books viewings and valuations, and saves the lead.<br>
  Free under the AGPL, with no paid version.
</p>

<p align="center">
  <a href="https://github.com/Invizo/invizocrm/actions/workflows/check.yml"><img src="https://github.com/Invizo/invizocrm/actions/workflows/check.yml/badge.svg" alt="Checks"></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/github/v/tag/Invizo/invizocrm?label=version" alt="Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-4f46e5" alt="License AGPL-3.0"></a>
</p>

<p align="center">
  <a href="https://invizocrm.com">Website</a> ·
  <a href="https://invizocrm.com/docs/">Documentation</a> ·
  <a href="#install-with-docker">Install</a> ·
  <a href="CHANGELOG.md">Release notes</a> ·
  <a href="https://github.com/Invizo/invizocrm/issues">Report a problem</a>
</p>

![The Today page with example records: people who wait for an answer, viewings and tasks](docs/pictures/today.webp)

## Why InvizoCRM

InvizoCRM is a self-hosted CRM for real estate agencies and estate agents. It holds your leads, properties, viewings and deals, and its AI assistant works on your website.

Buyers write in the evening and on Sundays, and they ask several agencies at once. InvizoCRM answers them right away, from your own homes and help articles. What the assistant cannot answer goes to a person, with the whole conversation.

Everything lands in one place: who asked, which home it is about, and when the viewing is. You choose the AI service, and your data stays on your server.

## What it does

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/pictures/chat.webp" alt="The assistant in the chat of an agency website">
      <h3>An assistant that books</h3>
      Answers from your homes and articles, shows free times, and books a viewing or valuation once the visitor says yes.
      <a href="https://invizocrm.com/docs/ai-assistant.html">Set up the assistant</a>
    </td>
    <td width="50%" valign="top">
      <img src="docs/pictures/inbox.webp" alt="The shared inbox with a conversation and its lead">
      <h3>One inbox</h3>
      Website chat, WhatsApp and text messages in one list, with the person and the home next to each conversation.
      <a href="https://invizocrm.com/docs/inbox.html">Work with the inbox</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/pictures/deals.webp" alt="The board with deals in their stages">
      <h3>Deals from first call to keys</h3>
      Pipelines for selling, buying and rentals, with offers, a closing checklist and commission.
      <a href="https://invizocrm.com/docs/deals.html">Work with deals</a>
    </td>
    <td width="50%" valign="top">
      <h3>And the rest of the day</h3>
      <ul>
        <li><a href="https://invizocrm.com/docs/properties.html">Properties</a> with photos, map and a public page</li>
        <li><a href="https://invizocrm.com/docs/requests.html">Buyers matched</a> with homes, both ways</li>
        <li><a href="https://invizocrm.com/docs/calendar.html">Calendar</a> with Google and Outlook</li>
        <li><a href="https://invizocrm.com/docs/email.html">Email</a> in your own mailbox</li>
        <li><a href="https://invizocrm.com/docs/automation.html">Automation</a> with ready-made rules</li>
        <li><a href="https://invizocrm.com/docs/enquiries.html">Portal enquiries</a> that become leads</li>
        <li><a href="https://invizocrm.com/docs/feeds.html">Listing feeds</a> in and out</li>
        <li><a href="https://invizocrm.com/docs/people-and-roles.html">Roles, teams and branches</a></li>
        <li><a href="https://invizocrm.com/docs/api.html">API, webhooks</a> and <a href="https://invizocrm.com/docs/ai-apps.html">MCP for AI apps</a></li>
      </ul>
    </td>
  </tr>
</table>

The homes and people in the pictures are invented.

## Install with Docker

You need [Docker](https://docs.docker.com/get-started/get-docker/) with Compose. No account at any outside service is needed.

**1. Get the code and make your keys**

```bash
git clone https://github.com/Invizo/invizocrm.git
cd invizocrm
./bin/setup
```

**2. Start it.** The first start builds the app and takes a few minutes.

```bash
docker compose up -d --wait
```

**3. Create your admin account.** Open the link this prints. It works once and for 24 hours.

```bash
docker compose exec app pnpm setup:admin
```

The app is then at http://localhost:4700. The first page asks for your agency's name, country and currency.

**4. Look around.** Add example records under Settings > Workspace. The same place removes them again. Or try the import with the files in [examples/agency](examples/agency) under Settings > Move in.

Emails go to a mail catcher at http://localhost:47825 and reach nobody until you set up sending. AI answers stay off until you add an AI service. [First steps](https://invizocrm.com/docs/first-steps.html) goes on from here.

## Know this first

This is an early version. No agency has used it for its daily work yet.

- **Connections met stand-ins only.** Telnyx, ToSend, Resend, Google, Microsoft, IMAP, listing servers and portals were built from public documentation. Try each with a test account before you rely on it.
- **The assistant has not met a real AI service.** It passed its fixed set of questions with a stand-in. Try it with your own provider before you put it on your website.
- **Moving in was tried with invented files.** Keep your old system until you have compared the results.
- **The app is in English.** The website chat, help center and public pages come in eight more languages, translated by machine and not reviewed. That includes Arabic and its layout from right to left.
- **There is no calling.** Phone calls are not part of this version.

The [changelog](CHANGELOG.md) has the full list.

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

Read the [changelog](CHANGELOG.md) and [make a backup](#back-up-and-restore) first, then:

```bash
git pull && docker compose build && docker compose up -d --wait
```

Does `git pull` say "You are not currently on a branch"? Then you installed from the tag `v0.1.0`, as this page used to say. Run `git switch main` once and start the update again. Your data and your `.env` stay as they are.

The database is updated before the new release starts. A release refuses to start on a database that a newer release has changed.

## Built with

Next.js, React and Tailwind CSS, PostgreSQL with Prisma, Valkey with BullMQ, and SeaweedFS for files. Everything runs in Docker.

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

## Help and contribute

- Found a problem or miss something? [Open an issue](https://github.com/Invizo/invizocrm/issues).
- Found a weakness in the security? [Report it privately](SECURITY.md).
- Want to change the code? [CONTRIBUTING.md](CONTRIBUTING.md) says how.

## License

AGPL-3.0-or-later. Anyone may use, change and host InvizoCRM. Whoever hosts a changed version must share the changes. Packages and fonts from others are in [THIRD-PARTY.md](THIRD-PARTY.md).
