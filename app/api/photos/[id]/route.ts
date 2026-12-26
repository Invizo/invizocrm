import { api, readBody } from "@/lib/http/api";
import { changePhoto, photoChange, removePhoto } from "@/lib/properties/photos";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  await changePhoto(context, params.id, await readBody(request, photoChange));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await removePhoto(context, params.id);
});
