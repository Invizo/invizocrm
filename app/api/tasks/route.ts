import { api, readBody } from "@/lib/http/api";
import { createTask, listTasks, taskInput } from "@/lib/calendar/tasks";

export const GET = api(async ({ request, context }) => {
  const query = new URL(request.url).searchParams;
  const state = query.get("state") === "done" ? "done" : "open";
  return { tasks: await listTasks(context, { state, person: query.get("person") || undefined }) };
});

export const POST = api(async ({ request, context }) => ({
  id: await createTask(context, await readBody(request, taskInput)),
}));
