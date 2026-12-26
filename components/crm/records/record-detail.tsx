"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ChecklistCard } from "@/components/crm/deals/checklist-card";
import { CommissionCard } from "@/components/crm/deals/commission-card";
import { PeopleCard, StageCard } from "@/components/crm/deals/deal-cards";
import { OffersCard } from "@/components/crm/deals/offers-card";
import { amountOf } from "@/components/crm/deals/shared";
import { MatchesCard } from "@/components/crm/properties/matches-card";
import { OriginCard } from "@/components/crm/properties/origin-card";
import { PortalsCard } from "@/components/crm/properties/portals-card";
import { PhotosCard } from "@/components/crm/properties/photos-card";
import { StatusCard } from "@/components/crm/properties/status-card";
import { RecordForm } from "@/components/crm/records/record-form";
import { statusTone, useColleagues, useFieldLabel, useValue, type FieldAccess } from "@/components/crm/records/shared";
import { WaitingTime } from "@/components/crm/waiting-time";
import { ConsentCard, useConsent } from "@/components/crm/records/consent-card";
import { ConvertButton, MergeDialog } from "@/components/crm/records/people-actions";
import { OpenWhatsapp } from "@/components/crm/records/open-whatsapp";
import { WriteEmail } from "@/components/crm/records/write-email";
import { Timeline } from "@/components/crm/records/timeline";
import { RowMenu, type RowAction } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { useFormat, useOffers } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { LoadError } from "@/components/invizo/ui/load-error";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { applies, DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";
import type { RecordView, RelatedGroup } from "@/lib/records/engine";

export function RecordDetail({
  slug,
  access,
  initial,
}: {
  slug: RecordDefinition["slug"];
  access: FieldAccess;
  initial: RecordView;
}) {
  const definition = DEFINITIONS[slug];
  const t = useT("records");
  const c = useT("common");
  const value = useValue();
  const labelOf = useFieldLabel();
  const router = useRouter();
  const colleagues = useColleagues();
  const client = useQueryClient();
  const offers = useOffers();
  const [editing, setEditing] = useState(false);
  const [focus, setFocus] = useState<string>();
  const [merging, setMerging] = useState(false);
  const path = `/api/records/${slug}/${initial.id}`;
  const record = useQuery({
    queryKey: ["record", slug, initial.id],
    queryFn: () => request<RecordView>(path),
    initialData: initial,
  }).data;
  const remove = useSave(() => request(path, { method: "DELETE" }), {
    done: t("deleted"),
    refresh: [["records", slug]],
    onDone: () => router.push(`/${slug}`),
  });
  const erase = useSave(() => request(`${path}/erase`, { method: "POST" }), {
    done: t("erased"),
    refresh: [
      ["records", slug],
      ["record", slug, initial.id],
      ["timeline", path],
      ["consent", path],
      ["related", path],
    ],
  });
  const isPerson = definition.type === "contact" || definition.type === "lead";
  const consent = useConsent(path, isPerson);
  const refused = (channel: string) =>
    consent.data?.channels.some((entry) => entry.channel === channel && entry.allowed === false);
  const marks: Record<string, string | false | undefined> = {
    phone: refused("CALL") && t("doNotCall"),
    phones: refused("CALL") && t("doNotCall"),
    email: refused("EMAIL") && t("doNotEmail"),
    emails: refused("EMAIL") && t("doNotEmail"),
  };
  const withMark = (name: string, content: React.ReactNode) =>
    marks[name] && content ? (
      <>
        {content} <StatusPill tone="danger">{marks[name]}</StatusPill>
      </>
    ) : (
      content
    );
  const more: RowAction[] = [
    ...(definition.type === "contact" && record.can.edit ? [{ label: t("merge"), onSelect: () => setMerging(true) }] : []),
    ...(isPerson && offers("erase")
      ? [
          {
            label: t("erase"),
            danger: true,
            onSelect: async () => {
              if (await askFirst(t("eraseQuestion", { name: record.name }), t("erase"))) void erase.run();
            },
          },
        ]
      : []),
    ...(record.can.delete
      ? [
          {
            label: t("deleteRecord"),
            danger: true,
            onSelect: async () => {
              if (await askFirst(t("deleteQuestion", { name: record.name }), t("deleteRecord"))) void remove.run();
            },
          },
        ]
      : []),
  ];
  const person = (id: string) => colleagues.data?.people.find((entry) => entry.id === id)?.name;
  const teams = record.teamIds.map((id) => colleagues.data?.teams.find((team) => team.id === id)?.name).filter(Boolean);
  const above = SHOWN_ABOVE[slug] ?? [];
  const facts: [string, React.ReactNode][] = [
    ...(record.became?.length ? [[t("became"), <Became key="became" made={record.became} />] as [string, React.ReactNode]] : []),
    ...definition.fields
      .filter((field) => field.name !== "name" && !above.includes(field.name))
      .filter((field) => access.readable.includes(field.name) && applies(field, record.values))
      .map((field): [string, React.ReactNode] => [
        labelOf(field),
        field.target ? (
          <Links slug={field.target!} records={record.links?.[field.name] ?? []} />
        ) : (
          withMark(field.name, value(field, record.values[field.name], record))
        ),
      ]),
    [t("assignedTo"), record.assignedToId ? person(record.assignedToId) : t("nobody")],
    [t("teams"), teams.join(", ")],
    [t("collaborators"), record.collaboratorIds.map(person).filter(Boolean).join(", ")],
  ];
  return (
    <div className="crm-page">
      <PageHeader
        title={record.name}
        subtitle={
          record.values.status === "NEW" ? (
            <WaitingTime since={record.createdAt} />
          ) : definition.type === "property" ? (
            <PropertyLine record={record} />
          ) : definition.type === "deal" && amountOf(record) ? (
            <strong className="num">{value(DEAL_VALUE, amountOf(record), record)}</strong>
          ) : undefined
        }
        actions={
          <>
            {record.can.edit ? (
              <button
                type="button"
                className="shell-btn"
                // On a deal the main thing to do is the next stage, right below.
                data-variant={definition.type === "deal" ? undefined : "primary"}
                onClick={() => {
                  setFocus(undefined);
                  setEditing(true);
                }}
              >
                {t("editRecord")}
              </button>
            ) : null}
            {isPerson && record.can.edit && access.readable.includes(definition.type === "lead" ? "email" : "emails") ? (
              <WriteEmail slug={slug} id={record.id} name={record.name} />
            ) : null}
            {isPerson && record.can.edit && access.readable.includes(definition.type === "lead" ? "phone" : "phones") ? (
              <OpenWhatsapp slug={slug} id={record.id} name={record.name} />
            ) : null}
            {definition.type === "lead" ? <ConvertButton record={record} /> : null}
            <RowMenu label={c("moreActions", { name: record.name })} actions={more} />
          </>
        }
      />
      <div className="crm-record-grid">
        <div className="crm-page">
          {definition.type === "property" ? (
            <>
              <PhotosCard propertyId={record.id} mayEdit={record.can.edit} />
              <StatusCard
                propertyId={record.id}
                currency={String(record.values.currency ?? "")}
                mayChange={record.can.edit && access.writable.includes("status")}
                updatedAt={record.updatedAt}
              />
              <PortalsCard
                propertyId={record.id}
                hideAddress={record.values.hideAddress === true}
                mayEdit={record.can.edit}
                updatedAt={record.updatedAt}
                onField={(field) => {
                  setFocus(field);
                  setEditing(true);
                }}
              />
              <OriginCard propertyId={record.id} mayEdit={record.can.edit} updatedAt={record.updatedAt} />
            </>
          ) : null}
          {slug === "deals" ? (
            <>
              <StageCard deal={record} mayPrice={access.readable.includes("finalPrice")} />
              <PeopleCard deal={record} />
            </>
          ) : null}
          <Card>
            <CardHeader>{t("details")}</CardHeader>
            <dl className="crm-facts">
              {facts.map(([label, content]) => (
                <div key={label} style={{ display: "contents" }}>
                  <dt>{label}</dt>
                  <dd>{content || <span className="muted">{t("noValue")}</span>}</dd>
                </div>
              ))}
            </dl>
          </Card>
          <Related path={path} />
          {isPerson ? <ConsentCard path={path} mayEdit={record.can.edit} /> : null}
        </div>
        <div className="crm-page">
          {slug === "properties" || slug === "requests" ? (
            <MatchesCard slug={slug} id={record.id} status={record.values.status} updatedAt={record.updatedAt} />
          ) : null}
          {slug === "deals" ? (
            <>
              <OffersCard deal={record} />
              <ChecklistCard dealId={record.id} open={record.stage?.outcome === "OPEN"} />
              <CommissionCard dealId={record.id} />
            </>
          ) : null}
          {record.can.history ? (
            <Timeline
              path={path}
              record={{ type: definition.type, id: record.id, name: record.name, phone: phoneOf(record) }}
              updatedAt={record.updatedAt}
              mayEdit={record.can.edit}
            />
          ) : null}
        </div>
      </div>
      {merging ? (
        <MergeDialog
          record={record}
          onClose={() => setMerging(false)}
          onMerged={() => {
            setMerging(false);
            void client.invalidateQueries();
          }}
        />
      ) : null}
      {editing ? (
        <RecordForm
          definition={definition}
          access={access}
          record={record}
          focus={focus}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void client.invalidateQueries({ queryKey: ["record", slug, initial.id] });
          }}
        />
      ) : null}
    </div>
  );
}

/** What a lead was turned into besides the contact. */
function Became({ made }: { made: NonNullable<RecordView["became"]> }) {
  return (
    <ul className="crm-plain">
      {made.map(({ slug, id, name }) => (
        <li key={id}>
          <Link className="link" href={`/${slug}/${id}`}>
            {name}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Fields the page shows in a card of their own, so the details leave them out. */
const SHOWN_ABOVE: Partial<Record<RecordDefinition["slug"], string[]>> = {
  properties: ["status", "currency"],
  deals: ["stageId", "propertyId", "value", "currency", "finalPrice", "closedOn", "lostReason"],
};
const DEAL_VALUE = DEFINITIONS.deals.fields.find((field) => field.name === "value")!;

/** Where it is and what it costs, under the street. */
function PropertyLine({ record }: { record: RecordView }) {
  const p = useT("properties");
  const t = useT("records");
  const format = useFormat();
  const { area, city, price, currency, purpose, status } = record.values;
  const place = [area, city].filter(Boolean).join(", ");
  return (
    <>
      {place ? `${place}, ` : ""}
      <strong className="num">{price ? format.price(String(price), String(currency), purpose) : p("noPrice")}</strong>{" "}
      {status ? <StatusPill tone={statusTone(status)}>{t(`status_${status}` as "status_ACTIVE")}</StatusPill> : null}
    </>
  );
}

const phoneOf = ({ values }: RecordView): string | undefined =>
  (values.phone as string | null) ?? (values.phones as string[] | undefined)?.[0] ?? undefined;

function Links({ slug, records }: { slug: string; records: { id: string; name: string }[] }) {
  const t = useT("records");
  if (!records.length) return <span className="muted">{t("noValue")}</span>;
  return records.map((entry, index) => (
    <span key={entry.id}>
      {index ? ", " : null}
      <Link className="link" href={`/${slug}/${entry.id}`}>
        {entry.name}
      </Link>
    </span>
  ));
}

/** Records that point here, for example the people of a company. */
function Related({ path }: { path: string }) {
  const t = useT("records");
  const c = useT("common");
  const related = useQuery({
    queryKey: ["related", path],
    queryFn: () => request<{ groups: RelatedGroup[] }>(`${path}/related`),
  });
  if (related.isError && !related.data)
    return (
      <Card>
        <CardHeader>{t("linkedRecords")}</CardHeader>
        <LoadError message={c("loadFailed", { what: t("linkedRecords") })} onRetry={() => void related.refetch()} />
      </Card>
    );
  return related.data?.groups
    .filter((group) => group.records.length)
    .map((group) => (
      <Card key={group.label}>
        <CardHeader>{t(group.label)}</CardHeader>
        <ul className="ui-rows">
          {group.records.map((entry) => (
            <li key={entry.id}>
              <Link className="link" href={`/${group.slug}/${entry.id}`}>
                {entry.name}
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    ));
}
