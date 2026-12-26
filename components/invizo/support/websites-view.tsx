"use client";

import Link from "next/link";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/invizo/support/layout";
import { SupportFirstWebsite } from "@/components/invizo/support/first-website";
import { DialogActions } from "@/components/settings/dialog-actions";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { websitePath } from "@/lib/support/permissions";

/** `manage` is whether this person may open the website's own pages. */
type Website = {
  id: number;
  name: string;
  url: string | null;
  archived: boolean;
  widgetUsed: boolean;
  botOn: boolean;
  open: number;
  responsible: { id: string; name: string }[];
  manage: boolean;
};

/** Every place the company talks to visitors, with its setup state and the people responsible for it. */
export function WebsitesView({
  websites,
  canEdit,
  listing,
  startAdding,
}: {
  websites: Website[];
  /** The website whose chat the public listing pages show. */
  listing: number | null;
  canEdit: boolean;
  startAdding: boolean;
}) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [adding, setAdding] = useState(startAdding && canEdit);
  const close = () => {
    setAdding(false);
    // A refresh should not open the form again.
    if (startAdding) router.replace("/support/websites");
  };
  return (
    <div className="support-page">
      <PageHeader
        title={t("propTitle")}
        sub={t("propSub")}
        canEdit={canEdit}
        actions={
          canEdit && websites.length ? (
            <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
              {t("propAdd")}
            </button>
          ) : null
        }
      />
      {adding ? <AddWebsite onClose={close} /> : null}
      {websites.length === 0 ? (
        <SupportFirstWebsite canAdd={canEdit} />
      ) : (
        <>
          <WebsiteTable websites={websites} />
          <ListingChat websites={websites.filter((website) => !website.archived)} chosen={listing} canEdit={canEdit} />
        </>
      )}
    </div>
  );
}

/** Which chat visitors find on the property pages this workspace publishes. */
function ListingChat({ websites, chosen, canEdit }: { websites: Website[]; chosen: number | null; canEdit: boolean }) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [value, setValue] = useState(chosen ? String(chosen) : "");
  const save = useSave(
    (id: string) => request("/api/support/websites", { method: "PATCH", body: { listingWebsiteId: id ? Number(id) : null } }),
    { done: t("propListingSaved"), onDone: () => router.refresh() },
  );
  return (
    <div className="support-listing-chat">
      <SelectField
        label={t("propListing")}
        hint={t("propListingHint")}
        error={save.error?.message}
        value={value}
        disabled={!canEdit || save.busy}
        onChange={(id) => {
          const before = value;
          setValue(id);
          void save.run(id).then((saved) => {
            if (!saved) setValue(before);
          });
        }}
        options={[
          { value: "", label: t("propListingNone") },
          ...websites.map((website) => ({ value: String(website.id), label: website.name })),
        ]}
      />
    </div>
  );
}

function WebsiteTable({ websites }: { websites: Website[] }) {
  const t = useT("supportAdmin");
  return (
    <TableBox>
      <table className="shell-table crm-table">
        <thead>
          <tr>
            <th scope="col">{t("propFieldName")}</th>
            <th scope="col">{t("propCardWidget")}</th>
            <th scope="col">{t("propCardBot")}</th>
            <th scope="col">{t("propCardResponsible")}</th>
            <th scope="col">{t("propCardOpen")}</th>
          </tr>
        </thead>
        <tbody>
          {websites.map((website) => (
            <tr key={website.id}>
              <td data-main>
                {website.manage ? (
                  <Link href={websitePath(website.id)} className="link">
                    {website.name}
                  </Link>
                ) : (
                  <strong>{website.name}</strong>
                )}
                {website.archived ? <StatusPill tone="warning">{t("propArchived")}</StatusPill> : null}
                {website.url ? <div className="muted">{website.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</div> : null}
              </td>
              <td data-label={t("propCardWidget")}>
                {website.archived
                  ? t("propWidgetStopped")
                  : website.widgetUsed
                    ? t("propWidgetInstalled")
                    : t("propWidgetNotInstalled")}
              </td>
              <td data-label={t("propCardBot")}>{website.botOn && !website.archived ? t("propOn") : t("propOff")}</td>
              <td data-label={t("propCardResponsible")} data-wrap>
                {website.responsible.length ? website.responsible.map((person) => person.name).join(", ") : t("propNobody")}
              </td>
              <td data-label={t("propCardOpen")} className="num">
                {website.open ? (
                  <Link
                    href={`/support/inbox?website=${website.id}`}
                    className="link"
                    aria-label={t("propOpenOf", { count: website.open, name: website.name })}
                  >
                    {website.open}
                  </Link>
                ) : (
                  0
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

function AddWebsite({ onClose }: { onClose: () => void }) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const add = useSave(
    () =>
      request<{ website: { id: number } }>("/api/support/websites", {
        method: "POST",
        body: { name: name.trim(), url: url.trim() },
      }),
    { quiet: true, onDone: ({ website }) => router.push(websitePath(website.id)) },
  );
  return (
    <Modal title={t("propAddTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void add.run();
        }}
      >
        <TextField label={t("propFieldName")} value={name} onChange={setName} maxLength={60} required hint={t("propNameHint")} />
        <TextField
          label={t("propFieldUrl")}
          optional
          value={url}
          onChange={setUrl}
          type="url"
          maxLength={200}
          placeholder="https://example.com"
        />
        {add.error ? (
          <p role="alert" className="support-error">
            {add.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={add.busy ? t("propAdding") : t("propAdd")} disabled={add.busy || !name.trim()} />
      </form>
    </Modal>
  );
}
