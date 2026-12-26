# Webhooks for your own systems

InvizoCRM can send a signed HTTPS request to an address of yours each time something happens to a record or in a conversation. An admin sets it up under Developers, API. Choose the events, and for conversations one website or all of them. "Send test" sends a made-up conversation, so you can check your side without a real visitor.

## Events

| Event | Sent when |
| --- | --- |
| `conversation.created` | A visitor starts a conversation. |
| `message.created` | A visitor, a person of the team or the chatbot writes. Internal notes are never sent. |
| `conversation.assigned` | A conversation is given to someone, or taken off them. |
| `conversation.solved` | A conversation is marked solved. |
| `conversation.reopened` | A solved conversation is opened again. |

For leads, contacts, companies, properties, requests, deals, offers, events and tasks there are three events each: `lead.created`, `lead.updated`, `lead.deleted` and so on. Their `data` holds `record`, the record as the API gives it when the event is first sent, and `changed`, the names of the fields that changed. A deleted record is named by its `id` and its last `name`.

A rule can send a record too, with the step "Send to a webhook". That event is `rule.reached`. Its `data` holds `rule`, the id and name of the rule and the id of its run, and `record`, the type, id and name of the record. Your system can read the rest through the API. It goes to the webhook the rule names, whichever events that webhook has chosen.

## The request

A `POST` with a JSON body and these headers:

| Header | Value |
| --- | --- |
| `X-Invizo-Event` | The event, for example `message.created` |
| `X-Invizo-Delivery` | The id of the event, the same on every retry |
| `X-Invizo-Signature` | `t=<unix seconds>,v1=<signature>` |

```json
{
  "id": "evt_3f9c1a",
  "type": "message.created",
  "created": "2026-12-25T09:30:00.000Z",
  "apiVersion": "2026-12-18",
  "data": {
    "conversation": {
      "id": "cm4x1",
      "number": 128,
      "subject": "Is this home still available?",
      "status": "open",
      "priority": "normal",
      "channel": "chat",
      "website": { "id": 7, "name": "Harbour Homes" },
      "visitor": { "name": "Test visitor", "email": "visitor@example.com" },
      "assigneeId": null,
      "tags": ["viewing"],
      "createdAt": "2026-12-25T09:29:12.000Z",
      "url": "https://crm.example.com/support/inbox?ticket=cm4x1"
    },
    "message": {
      "id": "cm4x2",
      "author": "visitor",
      "text": "Is this home still available?",
      "createdAt": "2026-12-25T09:30:00.000Z"
    }
  }
}
```

`message` is there only for `message.created`. `author` is `visitor`, `agent` or `bot`. A repeated event keeps its `id`, so store the ids you have handled and skip the ones you have seen.

## Check the signature

The secret is shown once, when you add the connection. Compare the signature with the raw body, before you parse it. This function also refuses requests older than five minutes:

```js
const { createHmac, timingSafeEqual } = require("node:crypto");

function verifyInvizoSignature(secret, rawBody, header) {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=", 2)));
  const time = Number(parts.t);
  if (!Number.isFinite(time) || !parts.v1 || Math.abs(Date.now() / 1000 - time) > 300) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${time}.${rawBody}`).digest("hex"));
  const given = Buffer.from(parts.v1);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
```

## Answers and retries

Answer with any 2xx status within 10 seconds. Do slow work after you have answered.

- No answer, a 5xx, a 408 or a 429: tried again up to four more times, after 30 seconds, 1, 2 and 4 minutes.
- Any other 4xx, or a redirect: not tried again.
- Ten failed deliveries in a row pause the connection and email the support managers. Turn it back on under Developers, API. Events that happen while it is paused are not sent later.

The connection shows its last deliveries with the status your server answered. They are kept for 30 days, and any of them can be sent again with the same content and the same id.

Only public HTTPS addresses are accepted. An address inside a private network is refused when you save it, and checked again before each delivery.
