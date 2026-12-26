import { notFound } from "next/navigation";
import { connection } from "next/server";
import { settings } from "@/lib/settings/env";

/** Whether to show the line that says this is a demo. */
export async function isDemo(): Promise<boolean> {
  await connection();
  return settings().DEMO_MODE;
}

/** First line of every page of the demo. In a normal installation these pages do not exist. */
export async function demoPage(): Promise<void> {
  if (!(await isDemo())) notFound();
}
