import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { FileVisibility } from "@prisma/client";
import { settings } from "@/lib/settings/env";

/** S3-compatible storage with one public bucket for listing photos and one private bucket for everything else. */

const clients = new Map<string, S3Client>();

function client(endpoint: string): S3Client {
  const env = settings();
  const known = clients.get(endpoint);
  if (known) return known;
  const created = new S3Client({
    region: env.STORAGE_REGION,
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: env.STORAGE_ACCESS_KEY, secretAccessKey: env.STORAGE_SECRET_KEY },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
    // The SDK waits forever by default, so a storage service that does not answer would hang the job.
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000, throwOnRequestTimeout: true },
  });
  clients.set(endpoint, created);
  return created;
}

const internal = () => client(settings().STORAGE_ENDPOINT);
/** Signs addresses that browsers open, so it uses the address browsers can reach. */
const external = () => client(settings().STORAGE_PUBLIC_URL);
export const bucketFor = (visibility: FileVisibility) =>
  visibility === "PUBLIC" ? settings().STORAGE_PUBLIC_BUCKET : settings().STORAGE_PRIVATE_BUCKET;

export async function ensureBuckets(): Promise<void> {
  for (const Bucket of [settings().STORAGE_PUBLIC_BUCKET, settings().STORAGE_PRIVATE_BUCKET]) {
    try {
      await internal().send(new HeadBucketCommand({ Bucket }));
    } catch {
      await internal()
        .send(new CreateBucketCommand({ Bucket }))
        .catch((error: Error) => {
          if (!/BucketAlready/.test(error.name)) throw error;
        });
    }
  }
}

/** Throws with the reason when the storage or one of its two buckets cannot be reached. */
export async function storageAnswers(): Promise<void> {
  for (const Bucket of [settings().STORAGE_PUBLIC_BUCKET, settings().STORAGE_PRIVATE_BUCKET])
    await internal().send(new HeadBucketCommand({ Bucket }));
}

/** Every key of a bucket, for a backup. */
export async function* listObjects(visibility: FileVisibility): AsyncGenerator<string> {
  let ContinuationToken: string | undefined;
  do {
    const page = await internal().send(new ListObjectsV2Command({ Bucket: bucketFor(visibility), ContinuationToken }));
    for (const entry of page.Contents ?? []) if (entry.Key) yield entry.Key;
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
}

export async function objectType(visibility: FileVisibility, key: string): Promise<string> {
  const head = await internal().send(new HeadObjectCommand({ Bucket: bucketFor(visibility), Key: key }));
  return head.ContentType ?? "application/octet-stream";
}

export async function putObject(visibility: FileVisibility, key: string, body: Uint8Array, type: string): Promise<void> {
  await internal().send(
    new PutObjectCommand({
      Bucket: bucketFor(visibility),
      Key: key,
      Body: body,
      ContentType: type,
      // Public photos have random names that never change their content.
      CacheControl: visibility === "PUBLIC" ? "public, max-age=31536000, immutable" : "private, no-store",
    }),
  );
}

export async function objectSize(visibility: FileVisibility, key: string): Promise<number | null> {
  try {
    const head = await internal().send(new HeadObjectCommand({ Bucket: bucketFor(visibility), Key: key }));
    return head.ContentLength ?? 0;
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function getObject(visibility: FileVisibility, key: string): Promise<Uint8Array | null> {
  try {
    const result = await internal().send(new GetObjectCommand({ Bucket: bucketFor(visibility), Key: key }));
    return (await result.Body?.transformToByteArray()) ?? null;
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function deleteObjects(visibility: FileVisibility, keys: string[]): Promise<void> {
  for (let start = 0; start < keys.length; start += 1_000) {
    const Objects = keys.slice(start, start + 1_000).map((Key) => ({ Key }));
    await internal().send(new DeleteObjectsCommand({ Bucket: bucketFor(visibility), Delete: { Objects, Quiet: true } }));
  }
}

/** Address the browser may upload exactly `size` bytes to, for ten minutes. Raw uploads are always private. */
export function signUpload(key: string, size: number): Promise<string> {
  const command = new PutObjectCommand({ Bucket: bucketFor("PRIVATE"), Key: key, ContentLength: size });
  return getSignedUrl(external(), command, { expiresIn: 600, signableHeaders: new Set(["content-length", "host"]) });
}

/** Address of a private file for one minute. Callers check permission first. */
export function signDownload(key: string, name: string, mime: string, inline: boolean): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: bucketFor("PRIVATE"),
    Key: key,
    ResponseContentType: mime,
    ResponseContentDisposition: `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  return getSignedUrl(external(), command, { expiresIn: 60 });
}

export function publicUrl(key: string): string {
  return `${settings().STORAGE_PUBLIC_URL}/${settings().STORAGE_PUBLIC_BUCKET}/${key}`;
}
