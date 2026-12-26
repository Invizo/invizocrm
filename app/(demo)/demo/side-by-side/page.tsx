import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TwoViews } from "@/components/demo/two-views";
import { readContext } from "@/lib/access/context";
import { demoPage } from "@/lib/demo/page";

export const metadata: Metadata = { title: "Website and CRM side by side" };

export default async function SideBySide() {
  await demoPage();
  if ((await readContext()).state !== "ok") redirect("/demo");
  return (
    <main className="demo-both">
      <h1 className="sr-only">Website and CRM side by side</h1>
      <TwoViews />
    </main>
  );
}
