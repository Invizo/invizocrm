"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AddressPlate } from "@/components/crm/address-plate";
import { WaitingTime } from "@/components/crm/waiting-time";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { LinkTabs } from "@/components/invizo/ui/tabs";
import { RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

// Sample text for development. Nothing here comes from or goes to the database.
const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><rect width="56" height="56" fill="#9ca3af"/></svg>')}`;
const ago = (minutes: number) => new Date(Math.floor(Date.now() / 60_000) * 60_000 - minutes * 60_000).toISOString();

function Loading({ name, fail }: { name: string; fail?: Error }) {
  const query = useQuery<string>({
    queryKey: ["dev-parts", name],
    queryFn: () => (fail ? Promise.reject(fail) : new Promise<string>(() => {})),
    retry: false,
  });
  return (
    <QueryState query={query} what={name} lines={3}>
      {(data) => <p>{data}</p>}
    </QueryState>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>{title}</CardHeader>
      <div className="ui-card-body">{children}</div>
    </Card>
  );
}

export function PartsExample({ refused, missing }: { refused: ReactNode; missing: ReactNode }) {
  const t = useT("common");
  const format = useFormat();
  const [since] = useState(() => [0, 20, 190, 3000].map(ago));
  const [filtered, setFiltered] = useState(true);
  const [answer, setAnswer] = useState("Nothing asked yet.");
  const ask = async () => {
    const yes = await askFirst("Delete 12 Harbour Street? Its viewings and offers go with it.", t("delete"));
    setAnswer(yes ? "Confirmed." : "Cancelled.");
  };
  return (
    <div style={{ display: "grid", gap: 16, maxWidth: 760 }}>
      <PageHeader title="Shared parts" subtitle="Sample data, shown in development only." />
      <LinkTabs
        label="Example tabs"
        current="/dev/parts"
        tabs={[
          { href: "/dev/parts", label: "Parts" },
          { href: "/today", label: "Today" },
        ]}
      />
      <Part title="Address plate">
        <div style={{ display: "grid", gap: 16 }}>
          <AddressPlate
            street="12 Harbour Street"
            area="Old Town"
            status="Available"
            tone="success"
            price={format.money(385000)}
            photo={PHOTO}
            noPhoto={t("noPhoto")}
            href="/dev/parts"
          />
          <AddressPlate
            street="Apartment 4, 118 Upper Riverside Gardens Walk"
            area="North Quay"
            status="Under offer"
            tone="warning"
            price={format.money(1250000)}
            noPhoto={t("noPhoto")}
          />
        </div>
      </Part>
      <Part title="Waiting time">
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {since.map((value) => (
            <li key={value}>
              <WaitingTime since={value} />
            </li>
          ))}
        </ul>
      </Part>
      <Part title="Buttons">
        <div className="ui-actions">
          <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAnswer("Primary pressed.")}>
            Book viewing
          </button>
          <button type="button" className="shell-btn" onClick={() => setAnswer("Plain pressed.")}>
            Call back
          </button>
          <button type="button" className="shell-btn" data-variant="danger" onClick={() => void ask()}>
            {t("delete")}
          </button>
          <button type="button" className="shell-btn" data-variant="primary" disabled>
            {t("save")}
          </button>
        </div>
        <p role="status">{answer}</p>
      </Part>
      <Part title="Loading">
        <Loading name="Properties" />
      </Part>
      <Part title="Failed">
        <Loading name="Contacts" fail={new RequestError(500, "error", "Server fault")} />
      </Part>
      <Part title="Refused by the server">
        <Loading name="Leads" fail={new RequestError(403, "forbidden", "Your access does not include leads.")} />
      </Part>
      <Part title="Empty">
        <EmptyState
          title="No properties yet"
          body="Add the first one to start matching buyers."
          action={
            <button type="button" className="shell-btn" onClick={() => setAnswer("Add property pressed.")}>
              Add property
            </button>
          }
        />
      </Part>
      <Part title="Filtered to nothing">
        {filtered ? (
          <EmptyState
            title="No properties match"
            body="Clear the filters to see all properties."
            action={
              <button type="button" className="shell-btn" onClick={() => setFiltered(false)}>
                Clear filters
              </button>
            }
          />
        ) : (
          <p>Filters cleared.</p>
        )}
      </Part>
      <Part title="No permission">{refused}</Part>
      <Part title="Not found">{missing}</Part>
    </div>
  );
}
