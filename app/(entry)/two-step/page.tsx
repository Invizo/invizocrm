import type { Metadata } from "next";
import { CodeForm } from "@/components/auth/code-form";
import { Entry } from "@/components/auth/entry";
import { nextPath } from "@/lib/auth/next-path";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Enter your code" };

export default async function TwoStepPage({ searchParams }: PageProps<"/two-step">) {
  const { way, next } = await searchParams;
  const t = await getT("auth");
  return (
    <Entry title={t("codeTitle")}>
      <CodeForm initialWay={way === "app" ? "app" : "email"} next={nextPath(next)} />
    </Entry>
  );
}
