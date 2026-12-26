import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkSignature,
  connectNumber,
  listSmsNumbers,
  listTemplates,
  listWhatsappNumbers,
  missedEvents,
  readBalance,
  readEvent,
  saveProfile,
  sendMessage,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "@/lib/channels/telnyx";
import { canRetry, laterState, type DeliveryState, type Outgoing } from "@/lib/channels/types";
import { deliveryNotice, fakeTelnyx, incomingSms, incomingWhatsapp, telnyxError } from "@/tests/support/telnyx";

const sms: Outgoing = { channel: "SMS", id: "out_1", from: "+14155550150", to: "+14155550164", text: "See you at 15:00." };
const whatsapp: Outgoing = { ...sms, channel: "WHATSAPP", text: "Yes, it is still free." };
const problemOf = async (answer: ReturnType<typeof telnyxError> | "down", message = sms) => {
  const telnyx = fakeTelnyx();
  telnyx.plan(answer);
  const sent = await sendMessage(telnyx.access, "profile-1", message);
  assert.equal(sent.ok, false);
  return (sent as Extract<typeof sent, { ok: false }>).problem;
};

test("each channel is sent in its own form", async () => {
  const telnyx = fakeTelnyx();
  for (const message of [
    sms,
    whatsapp,
    { ...sms, channel: "WHATSAPP", templateId: "t-1", values: ["Carlos", "Monday"] } as Outgoing,
  ])
    assert.equal((await sendMessage(telnyx.access, "profile-1", message)).ok, true);
  const base = { from: "+14155550150", to: "+14155550164", messaging_profile_id: "profile-1" };
  assert.deepEqual(
    telnyx.asked.map((a) => [a.method, a.path, a.body]),
    [
      ["POST", "/messages", { ...base, text: "See you at 15:00.", type: "SMS" }],
      [
        "POST",
        "/messages/whatsapp",
        { ...base, whatsapp_message: { type: "text", text: { body: "Yes, it is still free.", preview_url: false } } },
      ],
      [
        "POST",
        "/messages/whatsapp",
        {
          ...base,
          whatsapp_message: {
            type: "template",
            template: {
              template_id: "t-1",
              components: [
                {
                  type: "body",
                  parameters: [
                    { type: "text", text: "Carlos" },
                    { type: "text", text: "Monday" },
                  ],
                },
              ],
            },
          },
        },
      ],
    ],
  );
});

test("a second try after a lost answer is the same message", async () => {
  const telnyx = fakeTelnyx();
  const first = await sendMessage(telnyx.access, "profile-1", sms);
  const second = await sendMessage(telnyx.access, "profile-1", sms);
  assert.deepEqual(first, second);
  assert.equal(telnyx.asked[1].headers.get("idempotency-key"), "out_1");
});

test("a refusal says what to do, and only an outage is tried again", async () => {
  const kinds = {
    key: await problemOf(telnyxError(401, "10009", "Authentication failed")),
    balance: await problemOf(telnyxError(402, "20100", "Insufficient Funds")),
    stopped: await problemOf(telnyxError(400, "40300", "Blocked due to STOP message")),
    setup: await problemOf(telnyxError(400, "40300", "Forbidden", "The number is not assigned to a messaging profile")),
    country: await problemOf(telnyxError(400, "40309", "Region not whitelisted")),
    number: await problemOf(telnyxError(400, "40310", "Invalid 'to' address")),
    window: await problemOf(telnyxError(400, "40335", "Conversation window closed"), whatsapp),
    refused: await problemOf(telnyxError(422, "99999", "Something new")),
  };
  for (const [kind, problem] of Object.entries(kinds)) {
    assert.equal(problem.kind, kind);
    assert.equal(canRetry(problem), false, kind);
  }
  assert.equal((await problemOf(telnyxError(400, "40046", "Window closed"), whatsapp)).kind, "window");
  assert.deepEqual(await problemOf(telnyxError(429, "10011", "Too many requests", "", { "retry-after": "7" })), {
    kind: "busy",
    code: "10011",
    text: "Too many requests",
    retryAfterSeconds: 7,
  });
  assert.equal(canRetry(await problemOf({ status: 503, body: "<html>down</html>" })), true);
  assert.equal(canRetry(await problemOf("down")), true);
});

test("neither the key nor the words of a message end up in a problem", async () => {
  const problem = await problemOf(
    telnyxError(400, "40300", "Blocked due to STOP message", `KEY-test ${"text" in sms ? sms.text : ""}`),
  );
  assert.doesNotMatch(JSON.stringify(problem), /KEY-test|15:00/);
});

test("an SMS and a WhatsApp message arrive in the same form", () => {
  const text = readEvent(incomingSms("Is 8 Weavers Court still available?"));
  assert.ok(text?.kind === "message");
  assert.deepEqual(
    [text.channel, text.from, text.to, text.text, text.keyword],
    ["SMS", "+14155550164", "+14155550150", "Is 8 Weavers Court still available?", null],
  );
  const chat = readEvent(incomingWhatsapp({ type: "text", text: { body: "Could I see it on Saturday?" } }));
  assert.ok(chat?.kind === "message");
  assert.deepEqual(
    [chat.channel, chat.from, chat.to, chat.text, chat.outsideId, chat.at.toISOString()],
    ["WHATSAPP", "+491713920042", "+14155550150", "Could I see it on Saturday?", "wamid.1", "2026-12-25T10:00:00.000Z"],
  );
});

test("a picture, a hidden number and an unknown kind are kept", () => {
  const picture = readEvent(
    incomingWhatsapp({
      type: "image",
      image: { url: "https://media.example/1", mime_type: "image/jpeg", caption: "The kitchen" },
    }),
  );
  assert.ok(picture?.kind === "message");
  assert.equal(picture.text, "The kitchen");
  assert.deepEqual(picture.media, [{ url: "https://media.example/1", id: null, contentType: "image/jpeg" }]);
  const hidden = readEvent(incomingWhatsapp({ type: "text", text: { body: "Hi" }, from_user_id: "US.1" }, undefined, ""));
  assert.ok(hidden?.kind === "message");
  assert.deepEqual([hidden.from, hidden.fromUserId], [null, "US.1"]);
  const unknown = readEvent(incomingWhatsapp({ type: "poll" }));
  assert.ok(unknown?.kind === "message");
  assert.deepEqual([unknown.type, unknown.text], ["poll", null]);
});

test("an edit and a withdrawal point to the earlier message", () => {
  const edit = { original_message_id: "wamid.1", message: { type: "text", text: { body: "Sunday, not Saturday" } } };
  const edited = readEvent(incomingWhatsapp({ type: "edit", edit }));
  assert.ok(edited?.kind === "changed");
  assert.deepEqual([edited.outsideId, edited.text], ["wamid.1", "Sunday, not Saturday"]);
  const revoked = readEvent(incomingWhatsapp({ type: "revoke", revoke: { original_message_id: "wamid.1" } }));
  assert.ok(revoked?.kind === "changed");
  assert.equal(revoked.text, null);
  assert.equal(readEvent(incomingWhatsapp({ type: "edit", edit: { original_message_id: "wamid.1" } }))?.kind, "ignored");
});

test("STOP is seen on both channels, but not inside a sentence", () => {
  const keyword = (event: unknown) => {
    const read = readEvent(event);
    return read?.kind === "message" ? read.keyword : undefined;
  };
  assert.equal(keyword(incomingSms("Unsubscribe", undefined, { autoresponse_type: "STOP" })), "STOP");
  assert.equal(keyword(incomingSms(" stop ")), "STOP");
  assert.equal(keyword(incomingWhatsapp({ type: "text", text: { body: "Stop" } })), "STOP");
  assert.equal(keyword(incomingSms("Does the bus stop near the house?")), null);
  assert.equal(keyword(incomingSms("help")), null);
});

test("notices out of order and repeated never move a state back", () => {
  const states = [
    deliveryNotice("message.finalized", "m1", "delivered"),
    deliveryNotice("message.sent", "m1", "sent"),
    deliveryNotice("message.finalized", "m1", "delivered"),
    deliveryNotice("message.read", "m1", "read"),
    deliveryNotice("message.finalized", "m1", "delivered"),
  ].map((notice) => {
    const read = readEvent(notice);
    assert.ok(read?.kind === "state");
    return read.state;
  });
  const seen: DeliveryState[] = [];
  states.reduce<DeliveryState>((now, next) => {
    seen.push(laterState(now, next));
    return laterState(now, next);
  }, "queued");
  assert.deepEqual(seen, ["delivered", "delivered", "delivered", "read", "read"]);
});

test("a failed delivery carries its reason, and an unknown state changes nothing", () => {
  const errors = [{ code: "40310", title: "Invalid 'to' address" }];
  const failed = readEvent(deliveryNotice("message.finalized", "m1", "delivery_failed", { errors }));
  assert.ok(failed?.kind === "state");
  assert.deepEqual([failed.state, failed.problem?.kind], ["failed", "number"]);
  assert.equal(readEvent(deliveryNotice("message.finalized", "m1", "something_new"))?.kind, "ignored");
  assert.equal(readEvent({ ...incomingSms("Hi"), event_type: "whatsapp.messages" })?.kind, "ignored");
  assert.equal(readEvent({ hello: "there" }), null);
  assert.equal(readEvent(null), null);
});

test("a webhook passes the signature check as it arrives, and not after a change", () => {
  const telnyx = fakeTelnyx();
  const { body, headers } = telnyx.webhook(incomingSms("Hi"));
  const check = (text: string) =>
    checkSignature({
      body: text,
      signature: headers[SIGNATURE_HEADER],
      timestamp: headers[TIMESTAMP_HEADER],
      publicKey: telnyx.publicKey,
    }).ok;
  assert.equal(check(body), true);
  assert.equal(check(body.replace("Hi", "Ho")), false);
});

test("messages written while the server was down are found, in order and once", async () => {
  const telnyx = fakeTelnyx();
  const first = incomingSms("First", "2026-12-25T10:01:00.000Z");
  const second = incomingWhatsapp({ type: "text", text: { body: "Second" } }, "2026-12-25T10:02:00.000Z");
  const foreign = incomingSms("For another system", "2026-12-25T10:03:00.000Z", { messaging_profile_id: "profile-9" });
  for (const event of [second, first, second, foreign, incomingSms("Long ago", "2026-12-24T10:00:00.000Z")]) telnyx.lose(event);
  const missed = await missedEvents(telnyx.access, "profile-1", new Date("2026-12-25T10:00:00Z"));
  assert.ok(missed.ok);
  assert.deepEqual(
    missed.value.events.map((e) => e.kind === "message" && e.text),
    ["First", "Second"],
  );
  assert.equal(missed.value.complete, true);
  telnyx.plan("down");
  assert.equal((await missedEvents(telnyx.access, "profile-1", new Date())).ok, false);
});

test("all pages are read, and a list that is too long says so", async () => {
  const telnyx = fakeTelnyx();
  for (let i = 0; i < 250; i++) telnyx.lose(incomingSms(`Message ${i}`));
  const missed = await missedEvents(telnyx.access, "profile-1", new Date("2026-12-25T00:00:00Z"));
  assert.ok(missed.ok);
  assert.equal(missed.value.events.length, 250);
  for (let i = 0; i < 3800; i++) telnyx.lose(incomingSms(`More ${i}`));
  const more = await missedEvents(telnyx.access, "profile-1", new Date("2026-12-25T00:00:00Z"));
  assert.ok(more.ok);
  assert.equal(more.value.complete, false);
});

test("setting up: balance, profile, numbers and templates", async () => {
  const telnyx = fakeTelnyx();
  assert.deepEqual(await readBalance(telnyx.access), { ok: true, value: { available: 18.4, currency: "USD" } });
  assert.equal((await readBalance({ ...telnyx.access, apiKey: "wrong" })).ok, false);

  const profile = { name: "InvizoCRM", webhookUrl: "https://crm.example/api/channels/telnyx", countries: ["US", "DE"] };
  assert.deepEqual(await saveProfile(telnyx.access, { ...profile, profileId: null }), {
    ok: true,
    value: { profileId: "profile-1" },
  });
  await saveProfile(telnyx.access, { ...profile, profileId: "profile-1" });
  assert.deepEqual(
    telnyx.asked.slice(-2).map((a) => [a.method, a.path, a.body.webhook_api_version, a.body.whitelisted_destinations]),
    [
      ["POST", "/messaging_profiles", "2", ["US", "DE"]],
      ["PATCH", "/messaging_profiles/profile-1", "2", ["US", "DE"]],
    ],
  );

  telnyx.lists["/phone_numbers/messaging"] = [
    { id: "n1", phone_number: "+14155550150", country_code: "US", features: { sms: { domestic_two_way: true } } },
    {
      id: "n2",
      phone_number: "+4930123",
      country_code: "DE",
      messaging_profile_id: "profile-9",
      features: { sms: { domestic_two_way: false, international_outbound: true } },
    },
    { id: "n3", phone_number: "+97150", features: { sms: null } },
    { nonsense: true },
  ];
  const numbers = await listSmsNumbers(telnyx.access);
  assert.ok(numbers.ok);
  assert.deepEqual(
    numbers.value.map((n) => [n.id, n.canSend, n.canReceive, n.profileId]),
    [
      ["n1", true, true, null],
      ["n2", true, false, "profile-9"],
      ["n3", false, false, null],
    ],
  );

  const app = { phone_number: "+3", status: "CONNECTED", is_on_biz_app: true };
  telnyx.lists["/whatsapp/phone_numbers"] = [
    { phone_number: "+1", status: "CONNECTED", quality_rating: "GREEN" },
    { phone_number: "+2", status: "PENDING" },
    { ...app, coexistence_state: "syncing" },
    { ...app, coexistence_state: "active" },
  ];
  const chats = await listWhatsappNumbers(telnyx.access);
  assert.ok(chats.ok);
  assert.deepEqual(
    chats.value.map((n) => n.ready),
    [true, false, false, true],
  );

  await connectNumber(telnyx.access, "profile-1", { channel: "SMS", id: "n1" });
  await connectNumber(telnyx.access, "profile-1", { channel: "WHATSAPP", number: "+14155550150" });
  assert.deepEqual(
    telnyx.asked.slice(-2).map((a) => [a.path, a.body]),
    [
      ["/phone_numbers/n1/messaging", { messaging_profile_id: "profile-1" }],
      ["/whatsapp/phone_numbers/%2B14155550150/profile", { profile_id: "profile-1" }],
    ],
  );

  const template = { id: "t1", name: "viewing_reminder", language: "en" };
  telnyx.lists["/whatsapp/message_templates"] = [
    { ...template, status: "APPROVED" },
    { ...template, status: "REJECTED", rejection_reason: "INVALID_FORMAT" },
    { ...template, status: "IN_APPEAL" },
  ];
  const templates = await listTemplates(telnyx.access, "waba-1");
  assert.ok(templates.ok);
  assert.deepEqual(
    templates.value.map((t) => [t.state, t.reason]),
    [
      ["approved", null],
      ["refused", "INVALID_FORMAT"],
      ["waiting", null],
    ],
  );
});
