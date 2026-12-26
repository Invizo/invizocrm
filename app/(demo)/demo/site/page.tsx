import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readContext } from "@/lib/access/context";
import { workspaceDb } from "@/lib/db";
import { demoPage } from "@/lib/demo/page";
import { photoUrls } from "@/lib/files/upload";
import { formatMoney } from "@/lib/i18n/format";

export const metadata: Metadata = { title: { absolute: "Harbour Homes, example website" } };

/** The website of an invented agency, with the visitor's own homes and the chat the CRM brings. */
export default async function ExampleSite() {
  await demoPage();
  const seen = await readContext();
  if (seen.state !== "ok") redirect("/demo");
  const db = workspaceDb(seen.context.workspaceId);
  const [homes, widget] = await Promise.all([
    db.property.findMany({
      where: { publishedAt: { not: null }, publicSlug: { not: null }, status: "ACTIVE" },
      include: { photos: { orderBy: { position: "asc" }, take: 1, include: { file: true } } },
      orderBy: { createdAt: "asc" },
      take: 12,
    }),
    db.supportWidget.findFirst({ select: { key: true } }),
  ]);
  return (
    <main className="demo-site">
      <header>
        <strong>Harbour Homes</strong>
        <span className="muted">Example website of an invented agency</span>
      </header>
      <h1>Homes in Riverton</h1>
      <p>Ask in the chat for a home that fits, or open one of these.</p>
      <ul>
        {homes.map((home) => {
          const cover = home.photos[0] && photoUrls(home.photos[0].file)?.medium;
          return (
            <li key={home.id}>
              <Link href={`/homes/${home.publicSlug}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- the sizes are made on upload */}
                {cover ? <img src={cover.url} width={cover.width} height={cover.height} alt="" loading="lazy" /> : null}
                <strong>{home.name}</strong>
                <span>
                  {home.price === null
                    ? "Price on request"
                    : `${formatMoney("en", Number(home.price), home.currency, { maximumFractionDigits: 0 })}${home.purpose === "RENT" ? " a month" : ""}`}
                </span>
                <span className="muted">
                  {[home.bedrooms !== null && `${home.bedrooms} bedrooms`, home.area, home.city].filter(Boolean).join(", ")}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {widget ? <script async src="/support-widget.js" data-key={widget.key} /> : null}
    </main>
  );
}
