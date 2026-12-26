import type { ReactNode } from "react";
import { SectionHeadings } from "@/components/invizo/support/layout";
import { ManageHeader } from "@/components/invizo/support/website-manage";
import { loadManage } from "@/lib/support/manage";

/** The frame of a website's pages: which website, and its sections. Each section page checks access itself. */
export default async function Layout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { website, websites, sections } = await loadManage((await params).id);
  // The jump lists the live websites, plus this one when it is archived.
  const others = websites.filter((row) => !row.archived || row.id === website.id).map(({ id, name }) => ({ id, name }));
  return (
    <div className="support-manage">
      <ManageHeader website={website} sections={sections} websites={others} />
      <SectionHeadings>{children}</SectionHeadings>
    </div>
  );
}
