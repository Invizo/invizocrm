import type { Metadata } from "next";
import { TasksPage } from "@/components/crm/calendar/task-list";
import { NoAccess } from "@/components/crm/page-state";
import { getCrmContext } from "@/lib/access/context";
import { levelOf } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Tasks" };

export default async function TasksRoute() {
  const { access } = await getCrmContext();
  return levelOf(access, "task", "read") === "no" ? <NoAccess /> : <TasksPage />;
}
