import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { beginConnect, finishConnect } from "@/lib/calendar/outside/accounts";
import { closeDb, systemDb } from "@/lib/db";
import { readMailboxes } from "@/lib/mailbox/accounts";
import { changeDraft, createDraft, readDraft, sendDraft } from "@/lib/mailbox/drafts";
import { listThreads, readMessage } from "@/lib/mailbox/read";
import { syncMailbox } from "@/lib/mailbox/sync";
import { runOutbox } from "@/lib/outbox/run";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { rawMail } from "@/tests/support/mail-server";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

// Gmail and Microsoft Graph as their documentation describes them. No real account has been used.
for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"])
  process.env[name] = `test-${name.toLowerCase()}`;

type Provider = "google" | "microsoft";
type Kept = { id: string; raw: string; sent: boolean };
const guest = "guest@example.com";
const address = { google: "ann@gmail.example", microsoft: "ann@outlook.example" };
const HOUR = 3_600_000;
const mail = (id: string, subject: string, text: string, hours: number, answers?: string) =>
  rawMail({
    id,
    from: `Gwen Guest <${guest}>`,
    to: "ann@example.com",
    subject,
    text,
    at: new Date(Date.now() - hours * HOUR),
    answers,
  });

const service = {
  mail: new Map<string, Kept>(),
  sent: [] as { raw: string; threadId?: string }[],
  withdrawn: false,
  tooBusy: false,
  valid: "access-1",
  renewed: 0,
  scopes: "",
};
const lineOf = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, "im").exec(raw)?.[1]?.trim() ?? "";
const dateOf = (raw: string) => new Date(lineOf(raw, "Date"));

function gmail(url: URL, init?: RequestInit): Response {
  const path = url.pathname.replace("/gmail/v1/users/me", "");
  if (path === "/labels") {
    return Response.json({
      labels: [
        { id: "INBOX", name: "INBOX", type: "system" },
        { id: "SENT", name: "SENT", type: "system" },
        { id: "Label_1", name: "Newsletters", type: "user" },
      ],
    });
  }
  if (path === "/messages/send") {
    service.sent.push(sentBody(init));
    return Response.json({ id: "sent", threadId: "t1" });
  }
  if (path === "/messages") {
    const all = [...service.mail.values()].filter((one) => one.sent === (url.searchParams.get("labelIds") === "SENT")).reverse();
    // One message a page, to go through the pages.
    const at = Number(url.searchParams.get("pageToken") ?? 0);
    return Response.json({
      messages: all.slice(at, at + 1).map(({ id }) => ({ id, threadId: "t1" })),
      ...(at + 1 < all.length && { nextPageToken: String(at + 1) }),
    });
  }
  const found = service.mail.get(path.split("/")[2] ?? "");
  if (!found) return new Response("", { status: 404 });
  if (url.searchParams.get("format") === "raw") return Response.json({ raw: Buffer.from(found.raw).toString("base64url") });
  const headers = ["From", "To", "Subject", "Message-ID", "In-Reply-To", "References"].map((name) => ({
    name,
    value: lineOf(found.raw, name),
  }));
  return Response.json({
    ...{ id: found.id, threadId: "t1", labelIds: found.sent ? ["SENT"] : ["INBOX", "UNREAD"] },
    ...{ internalDate: String(+dateOf(found.raw)), payload: { headers: headers.filter((header) => header.value) } },
  });
}
function sentBody(init?: RequestInit) {
  const { raw, threadId } = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
  return { raw: Buffer.from(raw, "base64url").toString(), threadId };
}

function graph(url: URL, init?: RequestInit): Response {
  const path = decodeURIComponent(url.pathname.replace("/v1.0/me", ""));
  if (path === "") return Response.json({ mail: address.microsoft });
  if (path === "/mailFolders/inbox" || path === "/mailFolders/sentitems") return Response.json({ id: `long-${path.slice(13)}` });
  if (path === "/mailFolders")
    return Response.json({
      value: [
        { id: "long-inbox", displayName: "Posteingang" },
        { id: "long-9", displayName: "Archive" },
      ],
    });
  if (path === "/sendMail") {
    service.sent.push({ raw: Buffer.from(String(init?.body), "base64").toString() });
    return new Response(null, { status: 202 });
  }
  const folder = /^\/mailFolders\/(\w+)\/messages$/.exec(path)?.[1];
  if (folder) {
    const all = [...service.mail.values()].filter((one) => one.sent === (folder === "sentitems"));
    const at = Number(url.searchParams.get("$skip") ?? 0);
    const next = new URL(url);
    next.searchParams.set("$skip", String(at + 1));
    return Response.json({
      value: all.slice(at, at + 1).map(({ id, raw }) => ({
        ...{ id, conversationId: "t1", internetMessageId: lineOf(raw, "Message-ID"), subject: lineOf(raw, "Subject") },
        ...{ from: { emailAddress: { name: "Gwen Guest", address: guest } }, isRead: false, isDraft: false },
        ...{ toRecipients: [{ emailAddress: { address: address.microsoft } }], receivedDateTime: dateOf(raw).toISOString() },
      })),
      ...(at + 1 < all.length && { "@odata.nextLink": String(next) }),
    });
  }
  const found = service.mail.get(/^\/messages\/([^/]+)\/\$value$/.exec(path)?.[1] ?? "");
  return found ? new Response(found.raw) : new Response("", { status: 404 });
}

const outside: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname.endsWith("/token")) {
    if (service.withdrawn) return Response.json({ error: "invalid_grant" }, { status: 400 });
    service.valid = `access-${++service.renewed + 1}`;
    return Response.json({
      access_token: service.valid,
      refresh_token: "refresh-secret",
      expires_in: 3600,
      scope: service.scopes,
    });
  }
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${service.valid}`) return new Response("", { status: 401 });
  if (url.pathname.endsWith("/userinfo")) return Response.json({ email: address.google });
  if (service.tooBusy) return new Response("", { status: 429 });
  if (url.hostname === "gmail.googleapis.com") return gmail(url, init);
  assert.equal(url.hostname, "graph.microsoft.com");
  return graph(url, init);
};

let workspace = "";
let ann: CrmContext;
const deps = { fetch: outside };
before(async () => {
  workspace = await makeWorkspace("Services");
  ann = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ann Own" }), workspace);
});
after(async () => {
  await removeWorkspaces();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

const connect = async (provider: Provider, scopes?: string) => {
  const { url, keep } = await beginConnect(ann, provider, { shared: false, days: 30 });
  const asked = new URL(url).searchParams;
  service.scopes = scopes ?? asked.get("scope") ?? "";
  await finishConnect(ann, provider, { kept: keep, code: "code", state: asked.get("state") ?? "" }, deps);
};
const boxOf = async (provider: Provider) => (await readMailboxes(ann)).mailboxes.find((box) => box.address === address[provider]);
const inbox = async (id: string) =>
  (await listThreads(ann, { mailbox: id, view: "inbox", state: "open", q: "", page: 0 })).threads;

for (const provider of ["google", "microsoft"] as const) {
  test(`${provider}: connect, read, answer, renew and withdraw`, async () => {
    Object.assign(service, { withdrawn: false, tooBusy: false });
    service.mail.clear();
    service.sent.length = 0;
    for (const [id, subject, hours] of [
      ["m1", "The garden flat", 5],
      ["m2", "Re: The garden flat", 4],
    ] as const)
      service.mail.set(id, { id, raw: mail(`${provider}-${id}`, subject, `Text of ${id}`, hours), sent: false });

    await assert.rejects(connect(provider, "openid email"), /Not every right/);
    assert.equal(await boxOf(provider), undefined);
    await connect(provider);
    const box = (await boxOf(provider))!;
    await syncMailbox(workspace, box.id, deps);
    const [thread] = await inbox(box.id);
    assert.equal(thread?.count, 2, "both pages, in one conversation");
    assert.match((await readMessage(ann, thread!.id, false, deps)).text, /Text of m2/);
    const { access } = await systemDb().outsideAccount.findFirstOrThrow({
      where: { workspaceId: workspace, address: address[provider] },
    });
    assert.doesNotMatch(access, /refresh-secret/);

    // The access ran out: it is renewed without a word. Reading again brings only what is new.
    service.valid = "other";
    service.mail.set("m3", { id: "m3", raw: mail(`${provider}-m3`, "Re: The garden flat", "Text of m3", 1), sent: false });
    await syncMailbox(workspace, box.id, deps);
    assert.equal((await inbox(box.id))[0]?.count, 3);

    const draft = await createDraft(ann, { mode: "reply", messageId: (await inbox(box.id))[0]!.id });
    await changeDraft(ann, draft.id, { body: "Tomorrow at ten?" });
    await sendDraft(ann, draft.id, {}, deps);
    const soon = () => new Date(Date.now() + 60_000);
    service.tooBusy = true;
    await runOutbox(workspace, soon(), deps);
    assert.equal((await readDraft(ann, draft.id)).state, "waiting", "asked to wait, so it is tried again");
    service.tooBusy = false;
    await runOutbox(workspace, new Date(Date.now() + HOUR), deps);
    assert.equal(service.sent.length, 1);
    assert.match(service.sent[0]!.raw, /Tomorrow at ten\?/);
    assert.match(service.sent[0]!.raw, new RegExp(`In-Reply-To: <${provider}-m3>`, "i"));
    if (provider === "google") assert.equal(service.sent[0]!.threadId, "t1");

    Object.assign(service, { withdrawn: true, valid: "other" });
    await syncMailbox(workspace, box.id, deps);
    assert.equal((await boxOf(provider))!.state, "broken");
    assert.equal((await inbox(box.id)).length, 1, "what was read stays");
    service.withdrawn = false;
    await connect(provider);
    await syncMailbox(workspace, box.id, deps);
    assert.equal((await boxOf(provider))!.state, "works");
    assert.equal((await inbox(box.id))[0]?.count, 3);
  });
}
