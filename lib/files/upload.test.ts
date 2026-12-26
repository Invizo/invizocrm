import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { sniffType } from "@/lib/files/kinds";
import { ensureBuckets, getObject, objectSize, signDownload } from "@/lib/files/storage";
import {
  cleanAbandonedUploads,
  finishUpload,
  photoUrls,
  processFile,
  removeFiles,
  startUpload,
  UploadRefused,
} from "@/lib/files/upload";
import { closeQueue, jobQueue } from "@/lib/queue/jobs";
import { settings } from "@/lib/settings/env";

let workspaceId = "";
before(async () => {
  await ensureBuckets();
  const slug = `files-${process.pid}-${Date.now()}`;
  workspaceId = (await systemDb().workspace.create({ data: { name: "Files", slug } })).id;
});
after(async () => {
  await systemDb().workspace.delete({ where: { id: workspaceId } });
  await closeQueue();
  await closeDb();
});

const photo = () =>
  sharp({ create: { width: 2400, height: 1600, channels: 3, background: "#7a8f6a" } })
    .withExif({
      IFD0: { Make: "PhoneMaker" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "25/1 46/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "80/1 11/1 0/1" },
    })
    .jpeg()
    .toBuffer();

async function upload(name: string, bytes: Uint8Array, visibility: "PUBLIC" | "PRIVATE") {
  const { file, uploadUrl } = await startUpload({ workspaceId, userId: null, visibility, name, size: bytes.length });
  const sent = await fetch(uploadUrl, { method: "PUT", body: bytes as BodyInit });
  assert.equal(sent.status, 200, await sent.text());
  await finishUpload(workspaceId, file.id);
  const job = await jobQueue().getJob(`file-${file.id}`);
  assert.ok(job, "the check is queued");
  await job.remove();
  return (await processFile(workspaceId, file.id))!;
}

test("a photo is stored in three sizes without its location", async () => {
  const original = await photo();
  assert.ok((await sharp(original).metadata()).exif?.toString("latin1").includes("PhoneMaker"), "the test photo holds metadata");
  const file = await upload("IMG 0001.jpg", original, "PUBLIC");
  assert.equal(file.status, "READY");
  const urls = photoUrls(file)!;
  assert.deepEqual([urls.small.width, urls.medium.width, urls.large.width], [400, 960, 2000]);
  for (const size of Object.values(urls)) {
    const response = await fetch(size.url);
    // The test buckets are not listed as public in the storage settings, so read them with the key instead.
    const bytes = response.ok
      ? new Uint8Array(await response.arrayBuffer())
      : (await getObject("PUBLIC", new URL(size.url).pathname.split("/").slice(2).join("/")))!;
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.exif, undefined);
    assert.ok(!Buffer.from(bytes).includes("PhoneMaker"));
  }
  await removeFiles(workspaceId, [file.id]);
  assert.equal(await objectSize("PUBLIC", file.key), null);
});

test("a private photo also loses its location", async () => {
  const file = await upload("passport.jpg", await photo(), "PRIVATE");
  assert.equal(file.status, "READY");
  assert.equal((await sharp((await getObject("PRIVATE", file.key))!).metadata()).exif, undefined);
});

test("a program renamed to a photo is refused and deleted", async () => {
  const program = Buffer.concat([Buffer.from("MZ\x90\x00\x03\x00\x00\x00", "latin1"), Buffer.alloc(2_000, 7)]);
  const file = await upload("kitchen.jpg", program, "PUBLIC");
  assert.equal(file.status, "REJECTED");
  assert.equal(file.problem, "wrong_type");
  assert.equal(await objectSize("PRIVATE", file.key), null);
});

test("a damaged photo is refused as unreadable", async () => {
  const cut = (await photo()).subarray(0, 900);
  const file = await upload("cut.jpg", cut, "PUBLIC");
  assert.deepEqual([file.status, file.problem], ["REJECTED", "unreadable"]);
});

test("an upload larger than announced is not accepted by storage", async () => {
  const { uploadUrl } = await startUpload({ workspaceId, userId: null, visibility: "PRIVATE", name: "a.txt", size: 10 });
  const sent = await fetch(uploadUrl, { method: "PUT", body: "far more than ten characters" });
  assert.equal(sent.status, 403);
});

test("too large is refused before an address is given", async () => {
  await assert.rejects(
    startUpload({ workspaceId, userId: null, visibility: "PUBLIC", name: "big.jpg", size: 26 * 1024 * 1024 }),
    (error: UploadRefused) => error.problem === "too_large",
  );
});

test("private files cannot be read without a signed address", async () => {
  const file = await upload("contract.pdf", Buffer.from("%PDF-1.7\nsecret terms"), "PRIVATE");
  const open = await fetch(`${settings().STORAGE_PUBLIC_URL}/${settings().STORAGE_PRIVATE_BUCKET}/${file.key}`);
  assert.equal(open.status, 403);
  const signed = await fetch(await signDownload(file.key, file.name, file.mime!, false));
  assert.equal(signed.status, 200);
  assert.match(signed.headers.get("content-disposition") ?? "", /attachment; filename\*=UTF-8''contract\.pdf/);
});

test("uploads that never finished are cleaned after a day", async () => {
  const { file } = await startUpload({ workspaceId, userId: null, visibility: "PRIVATE", name: "left.txt", size: 5 });
  assert.equal(await workspaceDb(workspaceId).file.count({ where: { id: file.id } }), 1);
  await cleanAbandonedUploads(new Date(Date.now() + 25 * 3_600_000));
  assert.equal(await workspaceDb(workspaceId).file.count({ where: { id: file.id } }), 0);
});

test("the content decides the type", () => {
  const sniff = (text: string) => sniffType(Buffer.from(text, "latin1"));
  assert.equal(sniff("%PDF-1.4"), "application/pdf");
  assert.equal(sniff("name,email\nAna,ana@example.com"), "text/plain");
  assert.equal(sniff("<svg onload=alert(1)>"), null);
  assert.equal(sniff("<!doctype html>"), null);
  assert.equal(sniff("#!/bin/sh\nrm"), null);
  assert.equal(sniff("PK\x03\x04 some other zip"), null);
  assert.equal(sniff("\x7fELF\x02"), null);
});
