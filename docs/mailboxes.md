# Mailboxes

People can connect their own mailbox under Settings, Mailboxes, and admins can connect shared ones such as info@. Messages
with leads, contacts and companies then show up on their pages, and are answered from there.

## Which mailboxes work

- **IMAP and SMTP** work with any provider that offers them, without setting anything up. Many providers want an app
  password instead of the normal one. Only encrypted connections are used. People who are not admins cannot enter a
  server inside your own network.
- **Google and Microsoft** need an app you register there, the same one as for [calendars](calendars.md). Add the Gmail
  API with `gmail.readonly` and `gmail.send`, or the delegated permissions `Mail.Read` and `Mail.Send`.
  [What each service needs](approvals.md) names the reviews they ask for.

A shared mailbox of Microsoft without a sign-in of its own cannot be connected yet.

## What is read

- Messages from the start date on, in the inbox, the sent folder and the folders the person adds. New ones arrive within
  a few minutes.
- Of a message without a known person only the sender, the recipients, the subject and the date are stored. Its text is
  fetched when somebody opens it.
- Of a message with a known person the text is stored too. Files stay at the provider until somebody opens them.
- Reading here does not mark a message as read at the provider.

## Who sees it

- A mailbox and its list are open to its owner, or to the chosen people of a shared one. Admins have no way in.
- Messages with a lead, contact or company show on that record to everybody who may see the record. The owner can narrow
  this to their team or to themselves, and can make a message, a conversation or an address private.
- Private messages never show in a colleague's search or on a record.

## Shared mailboxes

Everybody sees who is writing an answer and who took a conversation. When it is switched on, a new sender becomes a
lead. Newsletters and automatic answers do not, nor do messages from before the mailbox was connected.

## Writing

An email leaves ten seconds after Send, and can be taken back until then, or it waits for the time you choose. It goes out
through the person's own mailbox and lands in its sent folder. One that is refused stays as a draft with the reason.
Emails through Microsoft may hold up to 3 MB.

## Safety

Messages are shown in a closed frame where nothing runs. Pictures from the internet stay out until you ask for them. A link
that names one address and opens another shows the real one. Passwords and access are stored encrypted, and leave the
database when the mailbox is disconnected. You then choose whether the messages stay.

## When a mailbox stops

A server that does not answer is tried again by itself. When a password or access is no longer accepted, the owner is
told, and connects it again on the same page. Nothing is stored twice.
