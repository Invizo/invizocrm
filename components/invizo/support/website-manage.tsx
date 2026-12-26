"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Avatar, Card, PageHeader, StatusChip } from "@/components/invizo/support/layout";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import type { Translate } from "@/lib/i18n/translate";
import type { NamespaceMessages } from "@/messages";
import { hasUnsavedChanges, useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import { websitePath, type WebsiteSection } from "@/lib/support/permissions";
import { askFirst } from "@/components/invizo/ui/confirm";

type Section = { id: WebsiteSection; label: string; href: string };

type T = Translate<NamespaceMessages<"supportAdmin">>;

const SECTION_KEYS = {
  overview: "propSectionOverview",
  people: "propSectionPeople",
  bot: "propSectionBot",
  help: "propSectionHelp",
  widget: "propSectionWidget",
  settings: "propSectionSettings",
} as const satisfies Record<WebsiteSection, string>;

async function send(url: string, method: "PATCH" | "PUT", body: unknown, fallback: string) {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(
    () => null,
  );
  if (res?.ok) return null;
  return ((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? fallback;
}

/** The top of a website's Manage page: the way back, which website this is, a jump to another one, and its sections. */
export function ManageHeader({
  website,
  sections,
  websites,
}: {
  website: { id: number; name: string; url: string | null; archived: boolean };
  sections: Section[];
  websites: { id: number; name: string }[];
}) {
  const t = useT("supportAdmin");
  const pathname = usePathname();
  const router = useRouter();
  // Overview's address is the start of every other section's, so it is current only when nothing else matches.
  const current =
    sections.find(
      (section) => section.id !== "overview" && (pathname === section.href || pathname.startsWith(`${section.href}/`)),
    )?.id ?? "overview";

  const tabs = useRef<HTMLElement>(null);

  // On a narrow screen the tabs scroll sideways, so the current one is brought into view.
  useEffect(() => {
    const nav = tabs.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && tab) nav.scrollLeft = tab.offsetLeft - nav.offsetLeft - (nav.clientWidth - tab.offsetWidth) / 2;
  }, [current]);

  async function jump(id: number) {
    if (hasUnsavedChanges() && !(await askFirst(t("propSwitchConfirm")))) return;
    // The same section of the other website; its page falls back to one the member may open.
    router.push(websitePath(id, current));
  }

  return (
    <header className="support-manage-head">
      <Link href="/support/websites" className="support-link support-manage-back">
        <span aria-hidden>‹ </span>
        {t("propBack")}
      </Link>
      <div className="support-manage-id">
        <div className="support-manage-title">
          <h1>{website.name}</h1>
          <p className="support-manage-kind">
            {website.url ? (
              <a href={website.url} target="_blank" rel="noreferrer" className="link">
                {website.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
              </a>
            ) : null}
            {website.archived ? <StatusChip tone="warn">{t("propArchived")}</StatusChip> : null}
          </p>
        </div>
        {websites.length > 1 ? (
          <label className="support-manage-jump">
            {t("propSwitch")}
            <select className="shell-select" value={website.id} onChange={(e) => jump(Number(e.target.value))}>
              {websites.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <nav ref={tabs} aria-label={t("propSectionsAria", { name: website.name })} className="support-tabs">
        {sections.map((section) => (
          <Link
            key={section.id}
            href={section.href}
            className="support-tab"
            aria-current={section.id === current ? "page" : undefined}
          >
            {t(SECTION_KEYS[section.id])}
          </Link>
        ))}
      </nav>
    </header>
  );
}

type OverviewWebsite = {
  id: number;
  name: string;
  archived: boolean;
  widgetUsed: boolean;
  botOn: boolean;
  open: number;
  articles: number;
  responsible: string[];
};

type SetupItem = { section: WebsiteSection; title: string; done: boolean; state: string; start: string; change: string };

/** The things a website can have in place, in the order a new website is usually set up. */
function setupItems({ archived, widgetUsed, botOn, articles, responsible }: OverviewWebsite, t: T): SetupItem[] {
  return [
    {
      section: "widget",
      title: t("propSetupWidget"),
      done: !archived && widgetUsed,
      state: archived ? t("propSetupWidgetArchived") : widgetUsed ? t("propSetupWidgetOn") : t("propSetupWidgetOff"),
      start: t("propSetupWidgetStart"),
      change: t("propSetupWidgetChange"),
    },
    {
      section: "people",
      title: t("propSetupPeople"),
      done: responsible.length > 0,
      state: responsible.length ? t("propSetupPeopleState", { names: responsible.join(", ") }) : t("propSetupPeopleNone"),
      start: t("propSetupPeopleStart"),
      change: t("propSetupPeopleChange"),
    },
    {
      section: "bot",
      title: t("propSetupBot"),
      done: !archived && botOn,
      state: botOn && !archived ? t("propSetupBotOn") : t("propSetupBotOff"),
      start: t("propSetupBotStart"),
      change: t("propSetupBotChange"),
    },
    {
      section: "help",
      title: t("propSetupHelp"),
      done: articles > 0,
      state: articles === 0 ? t("propSetupHelpNone") : t("propSetupHelpCount", { count: articles }),
      start: t("propSetupHelpStart"),
      change: t("propSetupHelpChange"),
    },
  ];
}

/** What is waiting on the website and what is set up for it. */
export function WebsiteOverview({ website, open }: { website: OverviewWebsite; open: WebsiteSection[] }) {
  const t = useT("supportAdmin");
  const items = setupItems(website, t);
  return (
    <div className="support-page">
      <h2 className="sr-only">{t("propOverviewHeading")}</h2>
      {website.archived ? (
        <p role="note" className="crm-notice">
          {t("propArchivedNote", { name: website.name })}
        </p>
      ) : null}
      <p className="support-waiting">
        {website.open ? t("propOpenLabel", { count: website.open }) : t("propOpenNone")}{" "}
        <Link href={`/support/inbox?website=${website.id}`} className="link">
          {t("propOpenInbox")}
        </Link>
      </p>
      <dl className="support-overview">
        {items.map((item) => (
          <div key={item.section} data-done={item.done || undefined}>
            <dt>{item.title}</dt>
            <dd>{item.state}</dd>
            {open.includes(item.section) ? (
              <dd>
                <Link href={websitePath(website.id, item.section)} className="link">
                  {item.done ? item.change : item.start}
                </Link>
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Who is responsible for the website. New conversations go to them first. */
export function WebsitePeople({
  website,
  members,
  responsible,
  canOpenTeam,
}: {
  website: { id: number; name: string };
  members: { id: string; name: string; role: string }[];
  responsible: string[];
  canOpenTeam: boolean;
}) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [picked, setPicked] = useState(responsible);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const dirty = picked.length !== responsible.length || picked.some((id) => !responsible.includes(id));
  useUnsavedChanges(dirty);

  async function save() {
    setBusy(true);
    setError(null);
    const failed = await send(`/api/support/websites/${website.id}/members`, "PUT", { userIds: picked }, t("propSaveFailed"));
    setBusy(false);
    if (failed) return setError(failed);
    setDone(true);
    // The refreshed list matches the ticks, so nothing reads as unsaved.
    router.refresh();
  }

  const toggle = (id: string, on: boolean) => (
    setDone(false),
    setPicked((current) => (on ? [...current, id] : current.filter((other) => other !== id)))
  );

  return (
    <div className="support-page">
      <PageHeader
        title={t("propPeopleTitle")}
        sub={t("propPeopleSub")}
        save={{ dirty, busy, error, onSave: () => void save() }}
      />
      <p role="status" className="support-muted">
        {done && !dirty ? t("propPeopleSaved") : ""}
      </p>
      <Card
        title={t("propPeopleCardTitle", { name: website.name })}
        actions={
          members.length ? (
            <span className="support-muted support-nowrap">
              {t("propPeopleChosen", { picked: picked.length, total: members.length })}
            </span>
          ) : null
        }
      >
        {members.length === 0 ? (
          <p className="support-muted">{t("propPeopleNoTeam")}</p>
        ) : (
          <>
            {picked.length === 0 ? <p className="support-readonly">{t("propPeopleNoneChosen")}</p> : null}
            <fieldset className="support-fieldset support-people" disabled={busy}>
              <legend className="sr-only">{t("propPeopleCardTitle", { name: website.name })}</legend>
              {members.map((member) => (
                <label key={member.id} className="support-person">
                  <input
                    type="checkbox"
                    checked={picked.includes(member.id)}
                    onChange={(e) => toggle(member.id, e.target.checked)}
                  />
                  <Avatar name={member.name} size={32} />
                  <span>
                    <strong>{member.name}</strong>
                    <small>{member.role}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          </>
        )}
      </Card>
      {canOpenTeam ? (
        <p className="support-muted">
          {rich(t("propPeopleTeamLink"), {
            link: (words) => (
              <Link href="/support/team" className="support-link">
                {words}
              </Link>
            ),
          })}
        </p>
      ) : null}
    </div>
  );
}
