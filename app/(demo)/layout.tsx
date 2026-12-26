import type { Metadata } from "next";
import { DemoBar } from "@/components/demo/demo-bar";
import { demoPage } from "@/lib/demo/page";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function DemoLayout({ children }: { children: React.ReactNode }) {
  await demoPage();
  return (
    <>
      <DemoBar />
      {children}
    </>
  );
}
