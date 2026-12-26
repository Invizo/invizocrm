import { api, readBody } from "@/lib/http/api";
import { deleteTask, taskChange, updateTask } from "@/lib/calendar/tasks";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  await updateTask(context, params.id, await readBody(request, taskChange));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await deleteTask(context, params.id);
});
