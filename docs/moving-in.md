# Moving in

There are two ways: files from any software, and a direct connection to EspoCRM.

## Files

Settings, Move in brings companies, contacts, leads, properties, deals and notes over from your earlier software. Add all exported files together, as CSV (UTF-8) or Excel. Their order does not matter: records find each other by the number they had before.

## Limits

- 10 files and 20,000 rows per move, 10 MB per file. For more, move several times. Records from HubSpot and EspoCRM that came in before are recognized by their number.
- Dates must start with year, month and day, like 2026-12-26.
- Attached files, emails, tasks and appointments are not in these exports and do not come over. The EspoCRM connection brings all of them except emails.

## What is recognized

Exports from HubSpot and EspoCRM are recognized by their column headings. The matching was written from public descriptions of both products. A column that is not in it is listed and stays out until you choose a field for it. For HubSpot, export with all properties and with the associated record IDs.

Other tables need headings in the first line. Common headings are matched for you, and you choose the rest. A matching can be saved under a name, downloaded and loaded in another InvizoCRM.

## The trial

The trial reads every row and shows how many records are new, already here or refused, and which links lead nowhere. Nothing is saved. Records with missing links come in only after you choose that.

## Consent

- Somebody who wants no emails or calls is put on the list of addresses that are not written to or called. This also holds for people who were here already, and it stays after an undo.
- Consent for emails is recorded only when the file holds the wording and the day. "Subscribed" alone is counted and shown, not recorded.

## Undo

A move can be undone for 30 days. Records that somebody changed or worked with since stay, together with the people, homes and companies they need. The page lists them. The rows that were refused can be downloaded for 30 days, then they are deleted.

Moving in sends no message and starts no rule, webhook or notification.

## Connecting EspoCRM

Settings, Move in, Connect EspoCRM reads an installation through its public interface. It only reads.

1. In EspoCRM, create an API user with the method API key.
2. Give it a role that may read all records of each kind, and users and teams. With a role that reads only its own records, EspoCRM answers with those and does not say that there are more. Compare the counts on the page with your lists.
3. Enter the address and the key. The page shows what may be read, what may not, and how many records there are.
4. Check who takes over whose records, the teams, the deal stages and the fields.
5. Run the trial. It reads everything and saves nothing.
6. Bring it in. It works in the background, can be stopped, and goes on where it stopped.

What comes over: companies, contacts, leads, targets (as leads), properties, requests, deals, meetings, calls, tasks, cases (as support tickets), documents, notes and attached files. Emails do not.

- **Fields.** Fields of the same meaning are matched for you. A field without a match is kept in a note, unless you choose a field for it or leave it out. New fields are not created for you.
- **Deals** need a stage. Deals of a stage without a place here are refused and listed.
- **Documents** that belong to no record are listed and not taken over.
- **People and companies already here** are linked and stay as they are.
- **Running it again** brings over what is new or changed in EspoCRM. When a field changed there, that value wins. A field that changed only here stays. Records removed here do not come back.
- **Refused records** are listed with the reason. The list can be downloaded, and they can be tried again. Runs and their lists are deleted after 30 days.
- **Consent** follows the rules above. Somebody who wants no emails or calls is taken over as such.
- The import sends no email or message, starts no rule, webhook, notification or reminder, and writes nothing to connected calendars.
- There is no undo in one step. Make a backup first, see [back up and restore](../README.md#back-up-and-restore).

This was tried against a stand-in that follows the public description of the interface, not yet against a real EspoCRM.
