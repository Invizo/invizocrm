import { api } from "@/lib/http/api";
import { finishRecordFile, openRecordFile, removeRecordFile } from "@/lib/records/files";

/** Sends the browser to an address that works for one minute. */
export const GET = api<{ id: string }>(
  async ({ context, params }) =>
    new Response(null, {
      status: 302,
      headers: { location: await openRecordFile(context, params.id), "cache-control": "no-store" },
    }),
);

/** The browser finished sending the bytes. */
export const POST = api<{ id: string }>(async ({ context, params }) => {
  await finishRecordFile(context, params.id);
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await removeRecordFile(context, params.id);
});
