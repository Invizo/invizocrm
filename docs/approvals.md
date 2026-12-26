# Approvals and accounts

What each outside service asks for before it works with InvizoCRM, and how long it can take. Every service is optional. Links lead to the provider's own page, because these rules change. Read on 25 December 2026.

An agency that runs InvizoCRM itself registers its own app and accounts. Nothing passes through the makers of InvizoCRM.

Calendars and mail are asked for separately. [Calendars](calendars.md) and [Mailboxes](mailboxes.md) list the few permissions each needs. Leave the mail permissions out when you only want calendars.

## Works without an approval

| Service | What you need |
|---|---|
| Any mailbox through IMAP and SMTP | Server names, user name and password. Some providers want an app password instead of the normal one |
| Email through [ToSend](https://tosend.com/docs/api/account-info) or [Resend](https://resend.com/docs/dashboard/domains/introduction) | An account, a verified sender domain and a key |
| Open in WhatsApp | Nothing. It opens the WhatsApp of the person who presses the button |
| Listing files at an address, by upload or over SFTP | The address or the file, and the owner's permission to use the listings |

## Google: Gmail and Google Calendar

1. Create a project and an OAuth client in the Google Cloud console and enter `<APP_URL>/api/connect/google/callback` as return address.
2. Ask for the [Gmail and Calendar scopes](https://developers.google.com/workspace/gmail/api/auth/scopes). Reading Gmail is a restricted scope.
3. Choose who may use the app. An app marked as [internal](https://support.google.com/cloud/answer/13461325) works for everyone in the agency's own Google Workspace without a review.
4. An app for people outside the agency needs Google's review, and a server that reads Gmail for other companies needs a [yearly security check](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification). Expect weeks.

Until then, a Gmail mailbox works through IMAP with an app password.

## Microsoft: Outlook and Microsoft 365

1. [Register an app](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app) in Microsoft Entra with the return address `<APP_URL>/api/connect/microsoft/callback`.
2. Add the delegated [permissions](https://learn.microsoft.com/en-us/graph/permissions-reference) `Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`, `User.Read` and `offline_access`.
3. Many companies let only an administrator agree to these permissions. Ask yours to agree once for everybody.
4. An app offered to other companies needs [publisher verification](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview).

## WhatsApp through Telnyx

1. A Telnyx account above trial level. [Trial accounts cannot use WhatsApp](https://developers.telnyx.com/docs/messaging/whatsapp/embedded-signup.md).
2. A Meta business account. Meta may ask for [business verification](https://www.facebook.com/business/help/2058515294227817) with company papers. This takes days, sometimes weeks.
3. A phone number, connected in Telnyx's portal through Meta's sign-in window.
4. Templates for messages outside the 24-hour window. Meta checks each one against its [business policy](https://business.whatsapp.com/policy).
5. Money in the Telnyx account. Meta [charges per message](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing), and Telnyx adds its own fee. An empty balance stops sending.

## Text messages through Telnyx

What is needed depends on the country of your number and of your clients. The setup page shows whether clients can answer a number.

| Where | What is asked |
|---|---|
| United States, ordinary number | [Brand and campaign registration (10DLC)](https://developers.telnyx.com/docs/messaging/10dlc/quickstart.md). Telnyx offers it to accounts at its [verified level](https://developers.telnyx.com/docs/account-setup/levels-and-capabilities.md) |
| United States and Canada, toll-free number | [Toll-free verification](https://developers.telnyx.com/docs/messaging/toll-free-verification.md) |
| Countries that register sender names | Registration of the name before the first text. For the United Arab Emirates Telnyx reports that [new names are on hold](https://support.telnyx.com/en/articles/6683438) |
| Everywhere else | Look up your country in Telnyx's portal before you promise clients that they can answer |

Have the rules for text messages in your country checked by a lawyer before you send any.

## Listing data

| Source | What is asked |
|---|---|
| Listing association with the [RESO Web API](https://www.reso.org/reso-web-api/) | A membership or a data licence, an access key, and the display rules of the association. The [standard itself](https://github.com/RESOStandards/transport) is public |
| Property portal, to publish listings or fetch enquiries | A contract with the portal and its access data. Portals usually ask for a test listing first |
| Property portal, enquiries by email | Nothing. Forward the portal's emails to the intake address |

## State of your applications

Keep this table for your own installation.

| Service | Applied on | State | Next step |
|---|---|---|---|
| Google | | Not applied | |
| Microsoft | | Not applied | |
| WhatsApp through Telnyx | | Not applied | |
| Text messages through Telnyx | | Not applied | |
| Listing data | | Not applied | |
| Portals | | Not applied | |
