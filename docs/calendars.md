# Calendars

People can connect their own Google or Outlook calendar under Settings, Calendars. Times when they are busy there are no
longer offered for viewings and visits, and their events from InvizoCRM are written to the calendar they choose.

## Set it up

You register one app with each provider you want to offer. Calendars stay off until you do.

### Google

1. Create a project in the Google Cloud console and turn on the Google Calendar API.
2. Create an OAuth client for a web application. Enter `<APP_URL>/api/connect/google/callback` as the return address.
3. Add the permissions `calendar.events` and `calendar.calendarlist.readonly`.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` and restart.

### Microsoft

1. Register an app in Microsoft Entra. Enter `<APP_URL>/api/connect/microsoft/callback` as a return address of the kind
   Web.
2. Add the delegated permissions `Calendars.ReadWrite`, `User.Read` and `offline_access`.
3. Create a client secret. Note the day it ends, because calendars stop on that day.
4. Set `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` in `.env` and restart. For an app of a single organization,
   also set `MICROSOFT_TENANT` to its directory id.

[What each service needs](approvals.md) lists the reviews a provider may ask for.

## What happens then

- The calendars are read every two minutes, and right after a change in InvizoCRM.
- An event that is marked as free, or that the person declined, does not block time.
- Of outside events only the start and the end are stored. Colleagues see them as busy.
- An event of InvizoCRM is written with its name, time, place and a link back. Contacts are not added as guests, so the
  provider sends them nothing.
- When somebody moves such an event in their own calendar, it moves in InvizoCRM too. The agent is asked before the
  contact hears about it.
- When somebody deletes it there, it is cancelled in InvizoCRM, and the agent is asked the same question. An event with
  several people goes ahead and is written again. So are the events when more than ten disappear at once.
- When an event was changed in both places, the later change stays, and the history of the event names the other time.
- The next 120 days are kept in step. Later events are written when their time comes nearer.
- When a calendar cannot be read, the busy times known so far still count.
