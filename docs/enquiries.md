# Enquiries from portals

InvizoCRM takes enquiries in three ways. Set them up under **Settings, Enquiries**. Every enquiry is stored before it is read. One that cannot be read waits for a person under **Leads, Enquiries to review**, with its original, and admins get a notice.

## A mailbox

Portals send their emails to a mailbox of the agency. InvizoCRM reads it over IMAP about every two minutes and starts with new mail. Mails are not deleted or marked as read.

## A forwarding address

Many mail services can pass an incoming mail on to a web address. Use the address shown in the settings. It holds a secret, so treat it like a password and renew it when it has leaked. The request is a `POST` with one of these bodies:

- The raw mail (RFC 822) as `message/rfc822` or `text/plain`
- A form with the raw mail in the field `email`, `body-mime`, `message` or `raw`
- JSON: `{ "raw": "<the raw mail>" }`

The answer is `204` when the mail is stored and `401` for an address that is not known.

## A portal's own interface

Add a portal connection. A portal or a script can then send enquiries, or InvizoCRM can ask for them.

An enquiry is JSON:

```json
{
  "id": "84213",
  "name": "Ana Lima",
  "email": "ana@example.com",
  "phone": "+351 912 345 678",
  "message": "Can I see the house on Saturday?",
  "propertyReference": "H-1042",
  "createdAt": "2027-01-12T09:30:00Z"
}
```

`name` and one of `email` and `phone` are needed to make a lead. `propertyReference` is the listing number in InvizoCRM. `id` makes it safe to send the same enquiry twice. Without it, the content decides.

**Sending:** `POST` one enquiry or a list of up to 100 to the address of the connection. The answer is `204` when it is stored, `401` for an address that is not known and `400` when it is not JSON.

**Asking:** enter an address and a key. InvizoCRM calls `GET <address>?after=<position>` with `Authorization: Bearer <key>` about every two minutes and expects:

```json
{ "enquiries": [], "next": "84213" }
```

`next` is the position for the next call. It may be left out when there is nothing new.

## The same person twice

When a portal sends both an email and an entry through its interface, the second one is added to the lead of the first. Two enquiries through the same way stay two leads.

## The first answer

The first answer is off until an admin turns it on. It goes only to an address that may be written to, at most three times a day, and names homes only while they are available. The booking link in it offers the free times of the agent.
