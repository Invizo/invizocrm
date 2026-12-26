import { api } from "@/lib/http/api";
import { notFound } from "@/lib/http/errors";
import { readFile } from "@/lib/mailbox/read";

/** Always a download and never a page: the file comes from outside and nobody has checked it. */
export const GET = api<{ id: string; part: string }>(async ({ context, params }) => {
  if (!/^\d{1,3}$/.test(params.part)) throw notFound("File");
  const { name, content } = await readFile(context, params.id, Number(params.part));
  return new Response(new Uint8Array(content), {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`)}`,
      "content-security-policy": "sandbox; default-src 'none'",
      ...{ "x-content-type-options": "nosniff", "cache-control": "private, no-store" },
    },
  });
});
