import { z } from "zod";
import { UploadRefused } from "@/lib/files/upload";
import { api, invalid, readBody } from "@/lib/http/api";
import { listPhotos, orderPhotos, photoOrder, startPhoto } from "@/lib/properties/photos";

const fileInput = z.object({ name: z.string().min(1).max(300), size: z.number().int().positive() });

export const GET = api<{ id: string }>(async ({ context, params }) => ({ photos: await listPhotos(context, params.id) }));

export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  const input = await readBody(request, fileInput);
  try {
    return await startPhoto(context, params.id, input);
  } catch (error) {
    if (error instanceof UploadRefused) throw invalid("This photo is larger than 25 MB.");
    throw error;
  }
});

export const PUT = api<{ id: string }>(async ({ request, context, params }) => {
  await orderPhotos(context, params.id, (await readBody(request, photoOrder)).ids);
});
