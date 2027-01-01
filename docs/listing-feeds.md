# Listing feeds

A listing feed reads homes from another system and keeps the properties in the CRM up to date. An admin adds feeds under
Settings, Listing feeds.

## Where homes can come from

- A listing service with a RESO Web API. It needs the address of the Property resource and an access token.
- A file at a web address.
- The newest file in a folder on an SFTP server. The key of the server is stored at the first connection. When it changes,
  the feed stops until an admin accepts the new key.
- A file you upload.

## Formats

| Format | File |
| --- | --- |
| RESO Data Dictionary | JSON from a RESO Web API |
| BLM | Text with `#HEADER#`, `#DEFINITION#` and `#DATA#` |
| OpenImmo | XML |
| REAXML | XML |
| Kyero | XML |
| Other | XML, JSON or CSV. An admin matches its fields once. |

A ZIP file can hold the data file and its photos.

Prices of rents are kept per month. Rents per week, quarter or year are converted.

## What a feed does

1. A new feed is tried out first. It shows the homes as it understood them, and adds nothing.
2. After Start importing, homes become properties. They start as drafts, or are published if the feed is allowed to and
   everything a public page needs is there.
3. Every run compares the file with the last one. Changed homes are updated. Homes that are no longer in the file are
   withdrawn, not deleted.
4. A field that somebody changed in the CRM is left alone from then on. The property page shows it, with a button to use
   the value of the feed again.

A home waits when a word in it is not known, when something important is missing, or when a property with its listing
number is there already. The feed page lists these homes with the reason.

Nothing changes when a file breaks off, holds no homes, or lacks more than half of the homes that were there before. An
admin can import the last kind anyway.

## Ending a feed

Kept homes become ordinary properties. Their public address, viewings and offers stay. Or the homes are withdrawn.

## Outgoing feeds

An outgoing feed is a file with the published homes of the agency that a portal, partner or website collects from
InvizoCRM. An admin makes one on the same page.

- The address of the feed is its key. Whoever has it can read the homes. "Replace the address" ends the old one at once.
- Every read holds the homes of that moment. A sold or withdrawn home is gone at the next read, unless the feed asks for
  sold homes.
- The file can use RESO field names, or XML, CSV or JSON with names the agency chooses. A layout can be saved as a file
  and used by another agency. It holds no address and no homes.
- Only facts of the public page can be in a feed. Owners, notes and documents cannot. A hidden address stays hidden.
- Homes that came in through a listing feed are left out until an admin allows them, because many sources do not allow
  passing them on.
- A feed holds at most 20,000 homes. An address may be read 60 times in ten minutes.

## Terms

- The agency needs the permission of its provider to import homes and to show them. Some providers ask for a text beside
  each home, the name of the listing office, a limit on photos, or that homes go offline when the feed cannot be read. All
  four are settings of a feed.
- The OpenImmo licence does not allow passing on its schema, so the schema is not part of this repository.

## What has not been confirmed

The readers were written from public descriptions and tried with files made for that purpose. Kyero publishes its import
description, the official ones of BLM and REAXML are not openly available. No reader has been tried with a real file of a
provider yet. If a file is read wrongly, please open an issue with a shortened example without personal data.
