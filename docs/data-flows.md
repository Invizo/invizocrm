# What data goes to others

A new installation sends nothing to anyone. Each row starts only after an admin sets it up.

| Service | When | What is sent | How to stop it |
|---|---|---|---|
| Your email server | Someone is invited, resets a password or gets a message, while no email service is chosen | The email and its address | Point `SMTP_URL` at another server |
| ToSend, Resend or your own SMTP server | The CRM sends an email and an admin chose this service in Settings, Email | The email, its address and its files | Go back to the server setting in Settings, Email |
| Telnyx, with your own account, and through it WhatsApp and the phone companies | An admin connected it in Settings, WhatsApp and SMS, and a message is sent, received or fetched | The phone numbers, the text, and the values that fill a template | Disconnect the account in Settings, WhatsApp and SMS |
| Google or Microsoft | A person connected their own calendar in Settings, Calendars | The name, time and place of that person's events, with a link back. Of the events there, only busy times are kept. See [Calendars](calendars.md) | The person disconnects it, or you remove the client id |
| Google, Microsoft or a mail server | A person connected a mailbox in Settings, Mailboxes | Emails written in that mailbox, with their files. Messages from it are read and kept. See [Mailboxes](mailboxes.md) | The mailbox is disconnected |
| The mailbox that receives portal enquiries | An admin entered it in Settings, Enquiries | The sign-in to that mailbox. New messages are read, nothing is written there. See [Enquiries](enquiries.md) | Remove the mailbox in Settings, Enquiries |
| A portal's own interface for enquiries | An admin entered its address and key in Settings, Enquiries | The key and the time of the last read. Enquiries come back | Remove the source in Settings, Enquiries |
| The person who sent an enquiry | An admin turned on the first answer in Settings, Enquiries | An email that names the home they asked about, with a link to book a viewing | Turn the first answer off |
| The address or server your listings come from | An admin added an incoming feed in Settings, Listing feeds | The sign-in to it and a request for the file. Homes and photos come back | End the feed |
| Portals, partners or websites that collect an outgoing feed | An admin made the feed in Settings, Listing feeds, and gave its address to them | The published facts of the chosen homes, with photos and the name and phone number of the agent. See [Listing feeds](listing-feeds.md) | Pause or delete the feed, or replace its address |
| A portal that homes are sent to | An admin connected it in Settings, Portals. No portal is offered in this version, because none has accepted InvizoCRM yet | The published facts of the homes of one team, with photos and the name and phone number of the agent, and the sign-in of that team. See [Portals](portals.md) | End the connection in Settings, Portals |
| Your map service | Someone opens a map | The visible map area and the reader's network address | Remove `MAP_STYLE_URL` |
| Your address lookup | Someone looks up a property's position, or a visitor asks the chatbot for homes near a place | The typed address, or the name of the place | Remove `GEOCODER_URL` |
| Your AI services | The chatbot answers, a teammate asks for a reply, a summary or help with an article, or a message is translated | The text of the conversation or article, the matching parts of your knowledge sources, and for the chatbot the public facts of the homes it found | Withdraw the agreement in Settings, Support, AI services |
| Websites you add as a knowledge source | You add the page, and when it is read again | A request for the page, nothing about you or your visitors | Remove the source |
| Addresses of your chatbot's own actions | The chatbot runs an action you set up | The values the action asks for, as you set them up | Turn the action off |
| Your own systems, through webhooks | A chosen event happens to a record or in a conversation | The record or the conversation and, if you chose so, the start of the message. See [Support events](support-webhooks.md) | Pause or remove the webhook under Developers, API |
| Programs that read or write your records | An admin made an API key under Developers, API, and gave it to them | What the key may read | Delete the key |
| People in your rules | An admin switched on a rule that sends | An email or text message made from your template, only where the person agreed or wrote first | Switch the rule off under Automation |
| Slack | A chosen event happens in a conversation | A short line about the conversation and, if you chose so, the start of the message | Pause or remove the connection |
| AI apps that your people connect | An admin allowed AI apps, a person connected one, and the app asks | What that person may see in the CRM, as far as the app asks for it. See [Connecting an AI app](ai-apps.md) | End the connection, or untick "Allow AI apps to connect" under Developers, MCP |
| The address of an AI app that describes itself | A person starts to connect such an app | A request for the app's document, nothing about you or the person | Register apps by hand instead |
| Your company sign-in | Someone signs in with their company account | The usual sign-in exchange with your own service | Turn company sign-in off |

Your own database, Redis and file storage hold everything else. They run next to the app unless you point the settings at others.
