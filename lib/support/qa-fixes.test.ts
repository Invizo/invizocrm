// Small faults found while trying the support screens by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { plainText, renderMarkdown } from "@/lib/support/markdown";
import { domainsError, parseDomains } from "@/lib/support/widget-domains";

test("a summary keeps what the author typed inside a line", () => {
  assert.equal(plainText("Need more?\n<script>alert(1)</script>"), "Need more? <script>alert(1)</script>");
  assert.equal(plainText("## Steps\n> quoted\n1 > 0 and contact_name #4"), "Steps quoted 1 > 0 and contact_name #4");
});

test("a refused link leaves only its label", () => {
  assert.equal(renderMarkdown("[bad](javascript:alert(1)) end"), "<p>bad end</p>");
  assert.match(renderMarkdown("[wiki](https://x.workspace/a_(b))"), /href="https:\/\/x\.workspace\/a_\(b\)"/);
});

test("domains are one per line or comma, and a bad line is quoted whole", () => {
  assert.deepEqual(parseDomains("acme.com, shop.acme.com;\nlocalhost"), ["acme.com", "shop.acme.com", "localhost"]);
  assert.match(domainsError(parseDomains("not a domain")) ?? "", /^Not a host name: not a domain\./);
});

async function workspace(label: string) {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { requireTenant } = await import("@/lib/support/tenant");
  const stamp = `${label}-${Date.now()}`;
  const workspace = await prisma.workspace.create({ data: { name: "QA", slug: `qa-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "qa", slug: `qa-app-${stamp}` } });
  const users: string[] = [];
  const member = async (name: string, supportLevel: "agent" | "junior" | "manager") => {
    const user = await prisma.user.create({ data: { email: `${name}-${stamp}@example.test`, name } });
    users.push(user.id);
    await prisma.membership.create({ data: { workspaceId: workspace.id, userId: user.id, supportLevel } });
    return user.id;
  };
  const clean = async () => {
    const where = { where: { workspaceId: workspace.id } };
    await prisma.supportNotificationState.deleteMany(where);
    await prisma.supportReadState.deleteMany(where);
    await prisma.supportMessage.deleteMany(where);
    await prisma.supportTicket.deleteMany(where);
    await prisma.supportSettings.deleteMany(where);
    await prisma.website.deleteMany(where);
    await prisma.membership.deleteMany(where);
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  };
  return {
    prisma,
    workspace,
    website,
    tenant: requireTenant({ workspaceId: workspace.id, websiteId: website.id }),
    member,
    clean,
  };
}

test("a note never hides a waiting visitor, and an unanswered escalation is announced", async () => {
  const { createTicket, appendMessage } = await import("@/lib/support/tickets");
  const { loadNotificationFeed, notifyEscalated, markTicketNotificationsRead } = await import("@/lib/support/notifications");
  const w = await workspace("note");
  try {
    const junior = await w.member("june", "junior");
    const tech = await w.member("tess", "agent");
    const boss = await w.member("mona", "manager");
    const ticket = await createTicket(w.tenant, {
      subject: "Help",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "anyone?" },
    });
    await appendMessage(w.tenant, ticket.id, { authorType: "NOTE", body: "Nobody was online." });
    assert.equal((await w.prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })).lastMessageAuthor, "VISITOR");
    assert.equal((await loadNotificationFeed(tech, w.workspace.id)).unread, 1);

    // Someone who had already read it is told again when it is escalated to their level.
    await w.prisma.supportReadState.create({
      data: {
        workspaceId: w.workspace.id,
        websiteId: w.website.id,
        userId: tech,
        ticketId: ticket.id,
        readAt: new Date(Date.now() + 60_000),
      },
    });
    assert.equal((await loadNotificationFeed(tech, w.workspace.id)).unread, 0);
    await notifyEscalated({ ...w.tenant, ticketId: ticket.id, level: "agent", byUserId: junior });
    const feed = await loadNotificationFeed(tech, w.workspace.id);
    assert.deepEqual([feed.unread, feed.entries[0]?.kind], [1, "ESCALATED"]);
    assert.equal(
      await w.prisma.supportNotificationState.count({
        where: { ticketId: ticket.id, userId: { in: [junior, boss] }, kind: "ESCALATED" },
      }),
      0,
    );
    await markTicketNotificationsRead(w.workspace.id, tech, ticket.id);
    assert.equal((await loadNotificationFeed(tech, w.workspace.id)).unread, 0);
  } finally {
    await w.clean();
  }
});

test("searching the default view reaches waiting and solved conversations; named views stay scoped", async () => {
  const tickets = await import("@/lib/support/tickets");
  const { scopeOf } = await import("@/lib/support/tenant");
  const w = await workspace("search");
  try {
    const waiting = await tickets.createTicket(w.tenant, {
      subject: "Invoice question",
      channel: "CHAT",
      requesterName: "Zelda",
    });
    await tickets.changeStatus(w.tenant, waiting.id, "PENDING");
    const solved = await tickets.createTicket(w.tenant, { subject: "Old invoice", channel: "CHAT", requesterName: "Zelda" });
    await tickets.changeStatus(w.tenant, solved.id, "SOLVED");
    const find = async (view: "inbox" | "solved", search?: string) =>
      (await tickets.listTickets(scopeOf(w.tenant), { view, userId: "u", filters: { search } })).tickets.map((t) => t.id).sort();
    assert.deepEqual(await find("inbox"), []);
    assert.deepEqual(await find("inbox", "zelda"), [waiting.id, solved.id].sort());
    assert.deepEqual(await find("inbox", String(waiting.number)), [waiting.id]);
    assert.deepEqual(await find("solved", "zelda"), [solved.id]);
  } finally {
    await w.clean();
  }
});

test("the away-form email is kept with the visitor, and opening the chat alone stores nobody", async () => {
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const w = await workspace("lead");
  try {
    const row = await widget.ensureWidget(w.tenant);
    await widget.saveWidget(w.tenant, {
      allowedDomains: ["homes.example.com"],
      prechatFields: [],
      autoMessages: {},
      quickReplies: [],
      autoCloseDays: null,
      botFirst: false,
    });
    const open = () => pub.openSession(row.key, { origin: "https://homes.example.com" });
    await open();
    const session = await open();
    const ctx = await pub.authenticatePublic(row.key, session.token);
    const sent = await pub.publicSend(ctx, { message: "Call me" });
    await pub.publicHandoff(ctx, sent.ticketId, "Away@Example.com");
    const known = await w.prisma.supportVisitor.findMany({
      where: { workspaceId: w.workspace.id, OR: [{ email: { not: null } }, { name: { not: null } }, { phone: { not: null } }] },
      select: { email: true },
    });
    assert.deepEqual(known, [{ email: "away@example.com" }]);
    const { cleanupVisitors } = await import("@/lib/support/visitor-clean");
    await cleanupVisitors(new Date(Date.now() + 31 * 86_400_000), w.workspace.id);
    assert.equal(
      await w.prisma.supportVisitor.count({ where: { workspaceId: w.workspace.id } }),
      1,
      "a chat that was only opened is forgotten after a month",
    );
  } finally {
    await w.clean();
  }
});

test("a collection name is used once per website", async () => {
  const help = await import("@/lib/support/help");
  const w = await workspace("collection");
  try {
    await help.createCollection(w.tenant, { title: "Guides" });
    await assert.rejects(() => help.createCollection(w.tenant, { title: "  guides " }), help.HelpConflictError);
    assert.equal(await w.prisma.helpCollection.count({ where: { websiteId: w.website.id } }), 1);
  } finally {
    await w.clean();
  }
});

test("asking for a person is the visitor's turn, even after an automatic answer", async () => {
  const { createTicket, appendMessage } = await import("@/lib/support/tickets");
  const { requestPerson } = await import("@/lib/support/chat");
  const { loadNotificationFeed } = await import("@/lib/support/notifications");
  const w = await workspace("handoff");
  try {
    const tech = await w.member("tina", "agent");
    const visitorKey = "visitor.example.test";
    const ticket = await createTicket(w.tenant, {
      subject: "Hours?",
      channel: "CHAT",
      visitorKey,
      firstMessage: { authorType: "VISITOR", body: "hours?" },
    });
    await appendMessage(w.tenant, ticket.id, { authorType: "SYSTEM", body: "We are open 9 to 5." });
    // The member had already looked at it while it was being answered automatically.
    await w.prisma.supportReadState.create({
      data: { workspaceId: w.workspace.id, websiteId: w.website.id, userId: tech, ticketId: ticket.id, readAt: new Date() },
    });
    assert.equal((await loadNotificationFeed(tech, w.workspace.id)).unread, 0);
    assert.equal((await requestPerson(w.tenant, visitorKey, ticket.id, { email: "v@example.com" })).mode, "email");
    assert.equal((await loadNotificationFeed(tech, w.workspace.id)).unread, 1);
  } finally {
    await w.clean();
  }
});

test("renaming a collection keeps names unique, and deleting it keeps its articles", async () => {
  const help = await import("@/lib/support/help");
  const w = await workspace("collections");
  try {
    const guides = await help.createCollection(w.tenant, { title: "Guides" });
    await help.createCollection(w.tenant, { title: "Billing" });
    await assert.rejects(() => help.updateCollection(w.tenant, guides.id, { title: " billing " }), help.HelpConflictError);
    await assert.rejects(() => help.updateCollection(w.tenant, guides.id, { title: "   " }), /needs a title/);
    await help.updateCollection(w.tenant, guides.id, { title: "GUIDES" });
    assert.equal((await help.listCollections(w.tenant))[0].title, "GUIDES");
    const article = await help.createArticle(w.tenant, { title: "Start", body: "Hello", collectionId: guides.id });
    await help.deleteCollection(w.tenant, guides.id);
    assert.equal((await help.getArticleForEdit(w.tenant, article.id)).collectionId, null);
    await w.prisma.helpArticle.deleteMany({ where: { workspaceId: w.workspace.id } });
  } finally {
    await w.prisma.helpCollection.deleteMany({ where: { workspaceId: w.workspace.id } });
    await w.clean();
  }
});

test("every widget language words the identification step itself", async () => {
  const { WIDGET_LANGUAGES, WIDGET_STRINGS } = await import("@/lib/support/widget-strings");
  const keys = [
    "tellUs",
    "detailsAsk",
    "startChat",
    "enterEmail",
    "fieldPhone",
    "callMe",
    "privacy",
    "badEmail",
    "badPhone",
    "contactNeeded",
    "callNoted",
    "backAt",
  ] as const;
  for (const lang of WIDGET_LANGUAGES) {
    assert.match(WIDGET_STRINGS[lang].callNoted, /\{phone\}/);
    assert.match(WIDGET_STRINGS[lang].backAt, /\{when\}/);
    if (lang !== "en")
      for (const key of keys) assert.notEqual(WIDGET_STRINGS[lang][key], WIDGET_STRINGS.en[key], `${lang} ${key}`);
  }
});
