import { test } from "node:test";
import assert from "node:assert/strict";

test("public config carries look and behaviour and never the secret or the domains", async () => {
  const { publicWidgetConfig } = await import("@/lib/support/widget");
  const { LAUNCHER_WORDS } = await import("@/lib/support/widget-strings");
  const row = {
    id: "w1",
    workspaceId: "workspace",
    websiteId: 7,
    key: `wk_${"a".repeat(24)}`,
    allowedDomains: ["secret-domain.example"],
    prechatFields: [],
    autoMessages: { greeting: "Hello there" },
    quickReplies: [],
    autoCloseDays: null,
    botFirst: true,
    platform: "react",
    accentColor: "#112233",
    launcher: "tab",
    side: "left",
    languages: ["de", "en"],
    offlineMode: "hide",
    greetingSeconds: 20,
    pathRules: ["/pricing", "/docs/*"],
    secureMode: true,
    requireIdentity: true,
    identitySecretEncrypted: "ENCRYPTED-SECRET",
    headerTitle: null,
    showTeam: false,
    headerPattern: false,
    askDetails: true,
    privacyText: null,
    privacyUrl: null,
    loadedAt: null,
    loadedOn: null,
    refusedAt: null,
    refusedOn: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const config = publicWidgetConfig(row, { botAccent: "#000000", botGreeting: null, inHours: false });
  const text = JSON.stringify(config);
  for (const leak of ["ENCRYPTED-SECRET", "secret-domain.example", "identitySecret", "allowedDomains", "workspaceId"])
    assert.ok(!text.includes(leak), leak);
  assert.deepEqual(config, {
    accent: "#112233",
    launcher: "tab",
    side: "left",
    languages: ["de", "en"],
    labels: { de: "Hilfe", en: "Support" },
    words: { de: LAUNCHER_WORDS.de, en: LAUNCHER_WORDS.en },
    offlineMode: "hide",
    inHours: false,
    greeting: { seconds: 20, text: "Hello there" },
    paths: ["/pricing", "/docs/*"],
    requireIdentity: true,
  });
  assert.equal(
    publicWidgetConfig(
      { ...row, greetingSeconds: null, accentColor: null },
      { botAccent: "#abcdef", botGreeting: null, inHours: true },
    ).greeting,
    null,
  );
  assert.equal(
    publicWidgetConfig({ ...row, accentColor: null }, { botAccent: "#abcdef", botGreeting: null, inHours: true }).accent,
    "#abcdef",
  );
});

test("path rules: exact paths and a trailing star", async () => {
  const { pathAllowed, widgetSettingsSchema } = await import("@/lib/support/widget");
  assert.equal(pathAllowed("/anything", []), true);
  assert.equal(pathAllowed("/pricing", ["/pricing", "/docs/*"]), true);
  assert.equal(pathAllowed("/pricing/", ["/pricing"]), true);
  assert.equal(pathAllowed("/pricing/enterprise", ["/pricing"]), false);
  assert.equal(pathAllowed("/docs/api/keys", ["/docs/*"]), true);
  assert.equal(pathAllowed("/blog", ["/pricing", "/docs/*"]), false);
  const base = { allowedDomains: [], prechatFields: [], autoMessages: {}, quickReplies: [], autoCloseDays: null, botFirst: true };
  assert.equal(widgetSettingsSchema.safeParse({ ...base, pathRules: ["pricing"] }).success, false);
  assert.equal(widgetSettingsSchema.safeParse({ ...base, greetingSeconds: 4 }).success, false);
  assert.equal(
    widgetSettingsSchema.safeParse({ ...base, greetingSeconds: 300, languages: ["de"], accentColor: "#4f46e5" }).success,
    true,
  );
  assert.equal(widgetSettingsSchema.safeParse({ ...base, accentColor: "red" }).success, false);
  assert.equal(widgetSettingsSchema.safeParse({ ...base, languages: [] }).success, false);
});

test("identity attributes: first 10 kept, only text, numbers and true/false", async () => {
  const { cleanAttributes } = await import("@/lib/support/public-chat");
  const many = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`k${i}`, i]));
  assert.equal(Object.keys(cleanAttributes(many)).length, 10);
  assert.deepEqual(
    cleanAttributes({ plan: "Pro", seats: 4, trial: false, nested: { a: 1 }, list: [1], none: null, html: "<b>x</b>" }),
    { plan: "Pro", seats: 4, trial: false, html: "<b>x</b>" },
  );
});

test("install check: private addresses are refused before and after redirects", async () => {
  const { isPrivateAddress, checkInstallation } = await import("@/lib/support/install-check");
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
  ])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "93.184.216.34", "2606:4700::1111", "::ffff:8.8.8.8"])
    assert.equal(isPrivateAddress(ip), false, ip);

  const widget = { key: `wk_${"k".repeat(24)}`, websiteId: 12, allowedDomains: ["acme.com"] };
  let calls = 0;
  const never = async () => {
    calls += 1;
    return { status: 200, location: null, body: "" };
  };
  for (const url of [
    "http://127.0.0.1/",
    "http://localhost:3000/",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://10.0.0.5/admin",
    "ftp://acme.com/",
    "http://user:pw@acme.example/",
    "http://db.internal/",
  ]) {
    const result = await checkInstallation(url, widget, never);
    assert.equal(result.ok, false, url);
  }
  assert.equal(calls, 0);
  const hops: string[] = [];
  const redirecting = async (url: URL) => {
    hops.push(url.href);
    return { status: 302, location: "http://169.254.169.254/latest", body: "" };
  };
  const bounced = await checkInstallation("https://acme.com/", widget, redirecting);
  assert.equal(bounced.ok, false);
  assert.match(bounced.message, /Private and local/);
  assert.deepEqual(hops, ["https://acme.com/"]);
  const loop = await checkInstallation("https://acme.com/", widget, async () => ({
    status: 301,
    location: "https://acme.com/again",
    body: "",
  }));
  assert.match(loop.message, /too many times/);
  const lookupRefused = await checkInstallation("https://acme.com/", widget, async () => {
    throw new Error("private_address");
  });
  assert.match(lookupRefused.message, /Private and local/);
});

test("install check: script, key, domain and identity are each reported", async () => {
  const { checkInstallation } = await import("@/lib/support/install-check");
  const key = `wk_${"k".repeat(24)}`;
  const widget = { key, websiteId: 12, allowedDomains: ["acme.com"] };
  const page = (body: string) => async () => ({ status: 200, location: null, body });
  const tag = (k: string) => `<html><script src="https://crm.example/support-widget.js" data-key="${k}" defer></script></html>`;

  const good = await checkInstallation("https://acme.com/pricing", widget, page(tag(key)));
  assert.deepEqual([good.ok, good.script, good.keyMatch, good.hostAllowed], [true, true, true, true]);
  assert.match(good.identity, /anonymous/);
  const missing = await checkInstallation("acme.com", widget, page("<html></html>"));
  assert.deepEqual([missing.ok, missing.script], [false, false]);
  const wrongKey = await checkInstallation("https://acme.com/", widget, page(tag(`wk_${"z".repeat(24)}`)));
  assert.deepEqual([wrongKey.ok, wrongKey.script, wrongKey.keyMatch], [false, true, false]);
  const wrongHost = await checkInstallation("https://other.io/", widget, page(tag(key)));
  assert.deepEqual(
    [wrongHost.ok, wrongHost.keyMatch, wrongHost.hostAllowed, wrongHost.addDomain],
    [false, true, false, "other.io"],
  );
  const identified = await checkInstallation(
    "https://acme.com/",
    widget,
    page(`${tag(key)}<script>InvizoSupport("identify", { userId: "u_1042", email: "a@b.test" });</script>`),
  );
  assert.match(identified.identity, /u_1042/);
  const down = await checkInstallation("https://acme.com/", widget, async () => ({ status: 503, location: null, body: "" }));
  assert.match(down.message, /503/);
});

test("satisfaction score is the share of happy ratings", async () => {
  const { summarize } = await import("@/lib/support/ratings");
  assert.deepEqual(summarize({}), { total: 0, happy: 0, neutral: 0, unhappy: 0, score: null });
  assert.deepEqual(summarize({ happy: 3, unhappy: 1 }), { total: 4, happy: 3, neutral: 0, unhappy: 1, score: 75 });
});

test("identity: signed users read history, forged and unsigned users do not, rotation cuts old signatures; ratings", async () => {
  process.env.INVIZO_INGEST_SECRET ||= "test-secret-for-widget";
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const { satisfaction } = await import("@/lib/support/ratings");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Ident", slug: `ident-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "Ident", slug: `ident-app-${stamp}` } });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const origin = "https://app.example.com";
  const base = {
    allowedDomains: ["app.example.com"],
    prechatFields: [{ key: "email", label: "Email", required: true }],
    autoMessages: {},
    quickReplies: [],
    autoCloseDays: null,
    botFirst: false,
  };
  const say = async (token: string, message: string) => pub.publicSend(await pub.authenticatePublic(w.key, token), { message });
  const w = await widget.ensureWidget(t);
  try {
    // Secure mode off: a name without a signature labels the chat and skips the form, and stays in its browser.
    await widget.saveWidget(t, base);
    const open = await pub.openSession(w.key, {
      origin,
      identity: {
        userId: "u_1",
        email: "Ada@Acme.test",
        name: "Ada",
        attributes: { plan: "Pro", seats: 3, html: "<img src=x onerror=alert(1)>" },
      },
    });
    assert.deepEqual([open.identified, open.history], [true, false]);
    const first = await say(open.token, "Where is my invoice?");
    const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id: first.ticketId } });
    assert.deepEqual([ticket.requesterEmail, ticket.requesterName], ["ada@acme.test", "Ada"]);
    const stored = await prisma.supportIdentity.findUniqueOrThrow({
      where: { websiteId_userKey: { websiteId: website.id, userKey: ticket.visitorKey as string } },
    });
    assert.deepEqual(
      [stored.userId, stored.verified, (stored.attributes as Record<string, unknown>).html],
      ["u_1", false, "<img src=x onerror=alert(1)>"],
    );
    const again = await pub.openSession(w.key, { origin, identity: { userId: "u_1" }, resume: open.resume });
    const history = await pub.publicHistory(await pub.authenticatePublic(w.key, again.token));
    assert.equal(history.ticketId, first.ticketId);
    assert.equal(history.messages.length, 1);

    // Secure mode on: only a correct signature counts.
    const secret = await widget.rotateIdentitySecret(t);
    assert.match(secret, /^sk_/);
    assert.ok(
      !(await prisma.supportWidget.findUniqueOrThrow({ where: { websiteId: website.id } })).identitySecretEncrypted?.includes(
        secret,
      ),
    );
    const signature = widget.signUserId(secret, "u_1");
    const early = await pub.openSession(w.key, { origin, identity: { userId: "u_1", signature } });
    assert.equal(early.resume, undefined, "a signed person needs no way back of this browser");
    const own = await say(early.token, "My rent went up");
    assert.notEqual(own.ticketId, first.ticketId);

    // Secure mode still off: whoever writes that name into the page, with or without a made-up signature, reads nothing.
    for (const identity of [
      { userId: "u_1", email: "ada@acme.test" },
      { userId: "u_1", signature: "0".repeat(64) },
    ]) {
      const claimed = await pub.openSession(w.key, { origin, identity });
      const ctx = await pub.authenticatePublic(w.key, claimed.token);
      assert.deepEqual([claimed.identified, claimed.history], [Boolean(identity.email), false]);
      assert.equal((await pub.publicHistory(ctx)).ticketId, null);
      assert.deepEqual((await pub.publicConversations(ctx)).conversations, []);
      await assert.rejects(
        () => pub.publicPoll(ctx, own.ticketId, null),
        (e: { code?: string }) => e.code === "not_found",
      );
    }
    const kept = await prisma.supportIdentity.findFirstOrThrow({
      where: { websiteId: website.id, userId: "u_1", verified: true },
    });
    assert.ok(kept.userKey.startsWith("user-"), "a claim does not overwrite the proven person");

    await widget.saveWidget(t, { ...base, secureMode: true });
    const signed = await pub.openSession(w.key, { origin, identity: { userId: "u_1", signature } });
    assert.deepEqual([signed.identified, signed.history], [true, true]);
    assert.equal((await pub.publicHistory(await pub.authenticatePublic(w.key, signed.token))).ticketId, own.ticketId);

    const forged = (identity: { userId: string; signature?: string }) => pub.openSession(w.key, { origin, identity });
    await assert.rejects(
      () => forged({ userId: "u_1" }),
      (e: { code?: string }) => e.code === "prechat_required",
    );
    await assert.rejects(
      () => forged({ userId: "u_1", signature: "0".repeat(64) }),
      (e: { code?: string }) => e.code === "prechat_required",
    );
    await assert.rejects(
      () => forged({ userId: "u_1", signature: widget.signUserId(secret, "u_2") }),
      (e: { code?: string }) => e.code === "prechat_required",
    );
    const anonymous = await pub.openSession(w.key, {
      origin,
      identity: { userId: "u_1", signature: "nope" },
      prechat: { email: "eve@evil.example" },
    });
    assert.deepEqual([anonymous.identified, anonymous.history], [false, false]);
    assert.equal((await pub.publicHistory(await pub.authenticatePublic(w.key, anonymous.token))).ticketId, null);
    await assert.rejects(
      async () => pub.publicPoll(await pub.authenticatePublic(w.key, anonymous.token), first.ticketId, null),
      (e: { code?: string }) => e.code === "not_found",
    );

    await widget.rotateIdentitySecret(t);
    await assert.rejects(
      () => forged({ userId: "u_1", signature }),
      (e: { code?: string }) => e.code === "prechat_required",
    );

    // Rating: asked once an agent closes the chat, saved once, counted for 30 days, never by someone else.
    const ctx = await pub.authenticatePublic(w.key, signed.token);
    assert.equal((await pub.publicPoll(ctx, own.ticketId, null)).rate, false);
    await assert.rejects(
      () => pub.publicRating(ctx, own.ticketId, "happy"),
      (e: { code?: string }) => e.code === "not_found",
    );
    await prisma.supportTicket.update({ where: { id: own.ticketId }, data: { status: "SOLVED", solvedAt: new Date() } });
    assert.equal((await pub.publicPoll(ctx, own.ticketId, null)).rate, true);
    await assert.rejects(
      async () => pub.publicRating(await pub.authenticatePublic(w.key, anonymous.token), own.ticketId, "unhappy"),
      (e: { code?: string }) => e.code === "not_found",
    );
    await pub.publicRating(ctx, own.ticketId, "happy", "  Quick and clear  ");
    assert.equal((await pub.publicPoll(ctx, own.ticketId, null)).rate, false);
    assert.deepEqual(
      await prisma.supportRating.findUniqueOrThrow({
        where: { ticketId: own.ticketId },
        select: { value: true, comment: true },
      }),
      { value: "happy", comment: "Quick and clear" },
    );
    assert.deepEqual(await satisfaction(t), { total: 1, happy: 1, neutral: 0, unhappy: 0, score: 100 });
    assert.equal((await satisfaction(t, 30, new Date(Date.now() + 31 * 86_400_000))).total, 0);
  } finally {
    await prisma.supportRating.deleteMany({ where: { websiteId: website.id } });
    await prisma.supportIdentity.deleteMany({ where: { websiteId: website.id } });
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});

test("contrast ratio follows WCAG", async () => {
  const { contrastRatio } = await import("@/lib/invizo/contrast");
  assert.equal(Math.round(contrastRatio("#000000", "#ffffff")), 21);
  assert.ok(contrastRatio("#4f46e5", "#ffffff") >= 4.5);
  assert.ok(contrastRatio("#facc15", "#ffffff") < 4.5);
});
