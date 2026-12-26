import { NoAccess } from "@/components/crm/page-state";
import { SupportFirstWebsite } from "@/components/invizo/support/first-website";
import { InboxView } from "@/components/invizo/support/inbox-view";
import { getCrmContext } from "@/lib/access/context";
import { getT } from "@/lib/i18n/server";
import { supportMember } from "@/lib/support/access";
import { loadInboxPage, MAX_PAGES } from "@/lib/support/inbox-data";
import { inboxFilterChoices } from "@/lib/support/inbox-filters";
import { isInboxView } from "@/lib/support/views";
import { getWebsites, responsibleWebsiteIds } from "@/lib/support/websites";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;

export async function generateMetadata() {
  return { title: (await getT("support"))("inboxTitle") };
}

export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const context = await getCrmContext();
  const member = await supportMember(context);
  if (!member) return <NoAccess />;
  const { workspaceId, user } = context;
  const websites = await getWebsites(workspaceId);
  if (websites.length === 0) return <SupportFirstWebsite framed headingLevel={1} canAdd={member.permissions.manageWebsites} />;
  const params = await searchParams;
  const view = first(params.view);
  const mine = await responsibleWebsiteIds(workspaceId, user.id);
  // Someone with websites of their own starts there, everyone else on all of them.
  const defaultFilter = mine.length ? "mine" : "all";
  const asked = first(params.website);
  const known = asked === "all" || (asked === "mine" && mine.length > 0) || websites.some(({ id }) => String(id) === asked);
  const filter = known ? asked! : defaultFilter;
  const websiteIds = filter === "all" ? websites.map(({ id }) => id) : filter === "mine" ? mine : [Number(filter)];
  const query = {
    view: isInboxView(view) ? view : ("inbox" as const),
    q: (first(params.q) ?? "").slice(0, 80),
    breaching: first(params.breaching) === "1",
    ticket: first(params.ticket),
    assignee: first(params.assignee)?.slice(0, 60) || null,
    priority: PRIORITIES.find((priority) => priority === first(params.priority)) ?? null,
    tag: first(params.tag)?.slice(0, 60) || null,
    property: first(params.property)?.slice(0, 60) || null,
    branch: first(params.branch)?.slice(0, 60) || null,
    website: filter === defaultFilter ? null : filter,
    pages: Math.min(Math.max(Math.trunc(Number(first(params.pages))) || 1, 1), MAX_PAGES),
  };
  const scope = { workspaceId, websiteIds };
  const [data, choices] = await Promise.all([
    loadInboxPage(scope, websites, user.id, query, member.permissions),
    inboxFilterChoices(context, scope, member.permissions),
  ]);
  return (
    <InboxView
      agentName={user.name}
      query={query}
      filter={filter}
      defaultFilter={defaultFilter}
      hasOwn={mine.length > 0}
      scopeIds={websiteIds}
      websites={websites.map(({ id, name, archived }) => ({ id, name, archived }))}
      choices={choices}
      canShowMore={data.more && query.pages < MAX_PAGES}
      {...data}
    />
  );
}
