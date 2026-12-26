import { test } from "node:test";
import assert from "node:assert/strict";
import type { Storage } from "@/lib/support/attachments";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const text = (s: string) => new TextEncoder().encode(s);

const memoryStorage = () => {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();
  const storage: Storage = {
    put: async (key, bytes, type) => void objects.set(key, { bytes, type }),
    get: async (key) => objects.get(key)?.bytes ?? null,
  };
  return { objects, storage };
};

test("only real images are accepted, whatever the name says", async () => {
  const { checkFile, MAX_ATTACHMENT_BYTES } = await import("@/lib/support/attachments");
  assert.deepEqual(checkFile({ name: "a.png", bytes: PNG }), { ok: true, type: "image/png", name: "a.png" });
  assert.deepEqual(checkFile({ name: "photo.png", bytes: JPEG }), { ok: true, type: "image/jpeg", name: "photo.png" });
  assert.equal(checkFile({ name: "gif.gif", bytes: text("GIF89a......") }).ok, true);
  assert.equal(checkFile({ name: "w.webp", bytes: text("RIFF0000WEBPVP8 ") }).ok, true);
  assert.equal(checkFile({ name: "x.png", bytes: text("<svg onload=alert(1)>") }).ok, false);
  assert.equal(checkFile({ name: "x.png", bytes: new Uint8Array() }).ok, false);
  const big = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
  big.set(PNG);
  assert.equal(checkFile({ name: "big.png", bytes: big }).ok, false);
});

test("file names lose paths and control characters", async () => {
  const { checkFile } = await import("@/lib/support/attachments");
  const result = checkFile({ name: '../../etc/"bad"\r\n.png', bytes: PNG });
  assert.equal(result.ok && result.name, "bad.png");
  const long = checkFile({ name: `${"a".repeat(300)}.png`, bytes: PNG });
  assert.equal(long.ok && long.name.length, 100);
});

test("stored file records are read back defensively", async () => {
  const { filesOf } = await import("@/lib/support/attachments");
  const good = { key: "support/o/1/abc", name: "a.png", type: "image/png", size: 12 };
  assert.deepEqual(filesOf({ files: [good, { key: 1 }, { ...good, type: "text/html" }] }), [good]);
  assert.deepEqual(filesOf({ auto: true }), []);
  assert.deepEqual(filesOf(null), []);
});

test("a multipart body over the cap is refused before it is read", async () => {
  const { readChatPost, MAX_ATTACHMENT_BYTES } = await import("@/lib/support/attachments");
  const form = new FormData();
  form.set("message", "see this");
  form.set("ticketId", "t1");
  form.set("file", new File([PNG], "a.png", { type: "image/png" }));
  const built = new Request("http://x/", { method: "POST", body: form });
  const body = await built.arrayBuffer();
  const headers = { "content-type": built.headers.get("content-type")!, "content-length": String(body.byteLength) };
  const post = await readChatPost(new Request("http://x/", { method: "POST", headers, body }));
  assert.deepEqual([post?.message, post?.ticketId, post?.file?.name], ["see this", "t1", "a.png"]);

  const huge = await readChatPost(
    new Request("http://x/", {
      method: "POST",
      headers: { ...headers, "content-length": String(MAX_ATTACHMENT_BYTES * 2) },
      body,
    }),
  );
  assert.equal(huge, null);
  const unsized = await readChatPost(
    new Request("http://x/", { method: "POST", headers: { "content-type": headers["content-type"] }, body }),
  );
  assert.equal(unsized, null);
  const json = await readChatPost(
    new Request("http://x/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "hi" }),
    }),
  );
  assert.deepEqual([json?.message, json?.file], ["hi", undefined]);
});

test("chat messages keep allowed files, ignore others and limit uploads", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const chat = await import("@/lib/support/chat");
  const { filesOf } = await import("@/lib/support/attachments");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Files test", slug: `files-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `files-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const visitorKey = "visitor-files";
  const { objects, storage } = memoryStorage();
  const options = () => ({
    storage,
    limiter: createLimiter({ limit: 100, windowMs: 60_000 }),
    uploadLimiter: createLimiter({ limit: 100, windowMs: 60_000 }),
    skipBot: true,
  });
  const stored = async (ticketId: string) =>
    (await prisma.supportMessage.findMany({ where: { ticketId, authorType: "VISITOR" }, orderBy: { createdAt: "asc" } })).map(
      (m) => ({ body: m.body, files: filesOf(m.attachments) }),
    );
  try {
    const first = await chat.sendChatMessage(t, visitorKey, { message: "", file: { name: "screen.png", bytes: PNG } }, options());
    assert.equal(first.fileRejected, null);
    assert.equal(first.bot?.kind, "fallback", "a file with no text goes to a person, not the model");
    const [one] = await stored(first.ticketId);
    assert.equal(one.body, "Sent a picture.");
    assert.equal(one.files[0].name, "screen.png");
    assert.ok(one.files[0].key.startsWith(`support/${workspace.id}/${website.id}/`));
    assert.equal(objects.get(one.files[0].key)?.type, "image/png");

    const bad = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "look", ticketId: first.ticketId, file: { name: "x.png", bytes: text("<html>") } },
      options(),
    );
    assert.match(bad.fileRejected ?? "", /PNG/);
    assert.deepEqual((await stored(first.ticketId))[1], { body: "look", files: [] }, "the text is kept and the file ignored");
    await assert.rejects(
      () =>
        chat.sendChatMessage(
          t,
          visitorKey,
          { message: " ", ticketId: first.ticketId, file: { name: "x.png", bytes: text("<html>") } },
          options(),
        ),
      (e: { code?: string }) => e.code === "empty",
    );

    const noStore = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "again", ticketId: first.ticketId, file: { name: "a.png", bytes: PNG } },
      { ...options(), storage: null },
    );
    assert.match(noStore.fileRejected ?? "", /not available/);

    const failing: Storage = {
      put: async () => {
        throw new Error("down");
      },
      get: async () => null,
    };
    const down = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "still here", ticketId: first.ticketId, file: { name: "a.png", bytes: PNG } },
      { ...options(), storage: failing },
    );
    assert.match(down.fileRejected ?? "", /could not be uploaded/);

    const tight = { ...options(), uploadLimiter: { take: () => false } };
    await assert.rejects(
      () =>
        chat.sendChatMessage(
          t,
          visitorKey,
          { message: "x", ticketId: first.ticketId, file: { name: "a.png", bytes: PNG } },
          tight,
        ),
      (e: { code?: string }) => e.code === "rate_limited",
    );

    const before = objects.size;
    await assert.rejects(
      () =>
        chat.sendChatMessage(
          t,
          "visitor-other",
          { message: "x", ticketId: first.ticketId, file: { name: "a.png", bytes: PNG } },
          options(),
        ),
      (e: { code?: string }) => e.code === "not_found",
    );
    assert.equal(objects.size, before, "nothing is uploaded for another visitorKey's conversation");
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.delete({ where: { id: workspace.id } });
    await prisma.$disconnect();
  }
});
