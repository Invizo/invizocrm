import type { RecordType, SettingsArea } from "@/lib/access/permissions";
import type { shell } from "@/messages/en/shell";

/** The sidebar, quick search and settings list all read this. A page is added here when it exists. */
export type NavPage = {
  href: string;
  label: keyof typeof shell;
  icon: string;
  /** Extra words that find the page in quick search. */
  keywords?: string;
  /** Another address that belongs to this entry, with `*` for one part of it. */
  covers?: string;
  needs?: { settings?: SettingsArea; support?: string; records?: RecordType; developers?: DeveloperPage };
};
/** The pages of the Developers section. Who may open each is decided on the server (lib/developers/pages.ts). */
export type DeveloperPage = "mcp" | "api" | "integrations";
export type NavSection = { id: string; label?: keyof typeof shell; pages: NavPage[] };

/** In the order of the sidebar. A group shows once it holds a page the person may open. */
export const NAV_SECTIONS: NavSection[] = [
  {
    id: "today",
    pages: [
      { href: "/today", label: "navToday", icon: "today", keywords: "home start dashboard" },
      {
        href: "/results",
        label: "navResults",
        icon: "analytics",
        keywords: "analytics reports figures reply times ratings commission",
      },
    ],
  },
  {
    id: "people",
    label: "sectionPeople",
    pages: [
      { href: "/leads", label: "navLeads", icon: "leads", keywords: "enquiries", needs: { records: "lead" } },
      {
        href: "/contacts",
        label: "navContacts",
        icon: "contacts",
        keywords: "clients buyers sellers",
        needs: { records: "contact" },
      },
      {
        href: "/companies",
        label: "navCompanies",
        icon: "companies",
        keywords: "agencies developers lenders",
        needs: { records: "company" },
      },
      { href: "/mail", label: "navMail", icon: "email", keywords: "email inbox messages write reply drafts sent" },
    ],
  },
  {
    id: "properties",
    label: "sectionProperties",
    pages: [
      {
        href: "/properties",
        label: "navProperties",
        icon: "properties",
        keywords: "homes listings land map",
        needs: { records: "property" },
      },
      {
        href: "/requests",
        label: "navRequests",
        icon: "requests",
        keywords: "buyers looking for matches",
        needs: { records: "request" },
      },
    ],
  },
  {
    id: "deals",
    label: "sectionDeals",
    pages: [
      { href: "/deals", label: "navBoard", icon: "board", keywords: "deals pipeline stage forecast", needs: { records: "deal" } },
      { href: "/offers", label: "navOffers", icon: "offers", keywords: "bid counter expiry", needs: { records: "offer" } },
    ],
  },
  {
    id: "calendar",
    pages: [
      {
        href: "/calendar",
        label: "navCalendar",
        icon: "calendar",
        keywords: "viewings appointments schedule events",
        needs: { records: "event" },
      },
      { href: "/tasks", label: "navTasks", icon: "tasks", keywords: "to do reminders calls due", needs: { records: "task" } },
    ],
  },
  {
    id: "support",
    label: "sectionSupport",
    pages: [
      {
        href: "/support/inbox",
        label: "navInbox",
        icon: "inbox",
        keywords: "conversations chat messages visitors",
        needs: { support: "/support/inbox" },
      },
      {
        href: "/support/chatbot",
        label: "navChatbot",
        icon: "chatbot",
        keywords: "ai assistant answers sources flows",
        covers: "/support/websites/*/bot",
        needs: { support: "/support/chatbot" },
      },
      {
        href: "/support/review",
        label: "navReview",
        icon: "review",
        keywords: "assistant quality wrong answers check conversations",
        needs: { support: "/support/review" },
      },
      {
        href: "/support/help",
        label: "navHelp",
        icon: "help",
        keywords: "articles collections questions",
        covers: "/support/websites/*/help",
        needs: { support: "/support/help" },
      },
      {
        href: "/support/websites",
        label: "navWebsites",
        icon: "websites",
        keywords: "chat window install script domains",
        needs: { support: "/support/websites" },
      },
      {
        href: "/support/team",
        label: "navSupportTeam",
        icon: "support-team",
        keywords: "levels capacity workload online",
        needs: { support: "/support/team" },
      },
    ],
  },
  { id: "calls", pages: [] },
  {
    id: "developers",
    label: "sectionDevelopers",
    pages: [
      {
        href: "/developers/mcp",
        label: "navMcp",
        icon: "mcp",
        keywords: "ai apps assistant connector connect key token model context protocol",
        needs: { developers: "mcp" },
      },
    ],
  },
];

export const SETTINGS_PAGES: NavPage[] = [
  { href: "/settings/account", label: "navAccount", icon: "account", keywords: "password two-step profile name theme" },
  {
    href: "/settings/hours",
    label: "navHours",
    icon: "hours",
    keywords: "days off holiday availability free times travel buffer",
  },
  {
    href: "/settings/calendars",
    label: "navCalendars",
    icon: "calendar",
    keywords: "google outlook microsoft sync busy connect phone",
  },
  {
    href: "/settings/mailboxes",
    label: "navMailboxes",
    icon: "email",
    keywords: "email gmail outlook microsoft imap smtp signature shared private connect",
  },
  {
    href: "/settings/workspace",
    label: "navWorkspace",
    icon: "workspace",
    keywords: "currency time zone country",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/move",
    label: "navMove",
    icon: "import",
    keywords: "import migrate switch hubspot espocrm csv excel",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/people",
    label: "navPeople",
    icon: "people",
    keywords: "invite members users",
    needs: { settings: "people" },
  },
  {
    href: "/settings/roles",
    label: "navRoles",
    icon: "roles",
    keywords: "rights permissions access levels",
    needs: { settings: "roles" },
  },
  { href: "/settings/teams", label: "navTeams", icon: "teams", keywords: "groups visibility", needs: { settings: "people" } },
  {
    href: "/settings/leads",
    label: "navLeadRules",
    icon: "leads",
    keywords: "round robin turn area rules assign",
    needs: { settings: "records" },
  },
  {
    href: "/settings/enquiries",
    label: "navEnquiries",
    icon: "enquiries",
    keywords: "portal mailbox email leads first answer intake",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/listings",
    label: "navListingSources",
    icon: "listingSources",
    keywords: "feed import export outgoing reso blm openimmo reaxml kyero sftp portal website homes",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/portals",
    label: "navPortals",
    icon: "portals",
    keywords: "publish advertise rightmove zoopla listing homes branch",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/pipelines",
    label: "navPipelines",
    icon: "board",
    keywords: "deals stages checklist closing lost reasons probability stuck",
    needs: { settings: "pipelines" },
  },
  {
    href: "/settings/templates",
    label: "navTemplates",
    icon: "document",
    keywords: "email text message whatsapp signature saved wording",
  },
  {
    href: "/settings/email",
    label: "navEmail",
    icon: "email",
    keywords: "tosend resend smtp sender quiet hours bounced mail service",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/channels",
    label: "navChannels",
    icon: "channels",
    keywords: "whatsapp sms text telnyx phone number api key message",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/automation",
    label: "navAutomation",
    icon: "automation",
    keywords: "rules workflow trigger reminder task runs automatic",
    needs: { settings: "workspace" },
  },
  {
    href: "/settings/outbox",
    label: "navOutbox",
    icon: "outbox",
    keywords: "waiting failed messages sending stopped",
    needs: { settings: "jobs" },
  },
  {
    href: "/settings/support",
    label: "navSupport",
    icon: "inbox",
    keywords: "opening hours reply targets saved replies translation ai provider webhooks connections",
    needs: { support: "/settings/support" },
  },
  {
    href: "/settings/sign-in",
    label: "navSignIn",
    icon: "signIn",
    keywords: "password rules two-step addresses company openid ldap directory",
    needs: { settings: "signIn" },
  },
  {
    href: "/settings/sessions",
    label: "navSessions",
    icon: "sessions",
    keywords: "sign-in log devices browsers",
    needs: { settings: "signIn" },
  },
  {
    href: "/settings/history",
    label: "navHistory",
    icon: "history",
    keywords: "audit log changes",
    needs: { settings: "history" },
  },
  {
    href: "/settings/health",
    label: "navHealth",
    icon: "health",
    keywords: "status worker queue storage database services errors",
    needs: { settings: "jobs" },
  },
  { href: "/settings/jobs", label: "navJobs", icon: "jobs", keywords: "failed background queue", needs: { settings: "jobs" } },
  {
    href: "/settings/data",
    label: "navData",
    icon: "data",
    keywords: "retention delete export backup privacy",
    needs: { settings: "workspace" },
  },
  { href: "/settings/about", label: "navAbout", icon: "about", keywords: "version licence source code" },
];

/** `settings` are the areas this person may open, decided on the server. */
export type NavViewer = {
  settings: readonly SettingsArea[];
  supportPages: readonly string[];
  /** Kinds of records the person may read. */
  records?: readonly RecordType[];
  developers?: readonly DeveloperPage[];
};

export function mayOpen(page: NavPage, viewer: NavViewer): boolean {
  if (page.needs?.settings && !viewer.settings.includes(page.needs.settings)) return false;
  if (page.needs?.support && !viewer.supportPages.includes(page.needs.support)) return false;
  if (page.needs?.records && !viewer.records?.includes(page.needs.records)) return false;
  if (page.needs?.developers && !viewer.developers?.includes(page.needs.developers)) return false;
  return true;
}

export const visibleSections = (viewer: NavViewer): NavSection[] =>
  NAV_SECTIONS.map((section) => ({ ...section, pages: section.pages.filter((page) => mayOpen(page, viewer)) })).filter(
    (section) => section.pages.length > 0,
  );

export const visibleSettings = (viewer: NavViewer): NavPage[] => SETTINGS_PAGES.filter((page) => mayOpen(page, viewer));

/** How many parts of the path an address matches, 0 when it is another address. */
function matched(pathname: string, address: string | undefined): number {
  const parts = address?.split("/") ?? [];
  const path = pathname.split("/");
  return parts.every((part, index) => part === "*" || part === path[index]) ? parts.length : 0;
}

/** The entry a path belongs to: the longest one it starts with, so a contact's page marks Contacts. */
export function currentPage<T extends { href: string; covers?: string }>(pathname: string, pages: readonly T[]): T | undefined {
  const reach = (page: T) => Math.max(matched(pathname, page.href), matched(pathname, page.covers));
  return pages.filter((page) => reach(page) > 0).sort((a, b) => reach(b) - reach(a))[0];
}

export type FoundPage = { href: string; label: string; section: string; keywords: string };

/** Pages whose name, words or section match, best first. */
export function searchPages(query: string, pages: readonly FoundPage[], limit = 6): FoundPage[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return pages.slice(0, limit);
  const score = (page: FoundPage) => {
    const label = page.label.toLowerCase();
    if (label.startsWith(wanted)) return 4;
    if (label.split(/[\s&/-]+/).some((word) => word.startsWith(wanted))) return 3;
    if (label.includes(wanted) || page.keywords.includes(wanted)) return 2;
    return page.section.toLowerCase().includes(wanted) ? 1 : 0;
  };
  return pages
    .map((page, index) => ({ page, index, points: score(page) }))
    .filter((entry) => entry.points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.page);
}
