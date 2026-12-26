"use client";

import { useState } from "react";
import { HoursFields } from "@/components/invizo/support/support-settings-fields";
import { TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { ACCESS_KEYS, type TeamRow } from "@/components/settings/queries";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { hoursErrors, hoursForm, type HoursForm } from "@/lib/support/settings-form";

const WEEK: [number, number] = [540, 1020];

const usualHours = (): HoursForm => ({
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  days: { mon: WEEK, tue: WEEK, wed: WEEK, thu: WEEK, fri: WEEK, sat: null, sun: null },
});

export function BranchDialog({
  team,
  websites,
  onClose,
}: {
  team: TeamRow;
  websites: { id: number; name: string }[];
  onClose: () => void;
}) {
  const t = useT("settings");
  const branch = team.branch;
  const [address, setAddress] = useState(branch?.address ?? "");
  const [phone, setPhone] = useState(branch?.phone ?? "");
  const [areas, setAreas] = useState(branch?.areas.join(", ") ?? "");
  const [websiteIds, setWebsiteIds] = useState(branch?.websiteIds.map(String) ?? []);
  const [hours, setHours] = useState<HoursForm | null>(branch?.hours ? hoursForm(branch.hours) : null);
  const [isDefault, setIsDefault] = useState(branch?.isDefault ?? false);
  const wrong = hours ? hoursErrors(hours) : {};
  const save = useSave(
    () =>
      request(`/api/teams/${team.id}/branch`, {
        method: "PUT",
        body: {
          address: address.trim() || null,
          phone: phone.trim() || null,
          hours,
          areas: areas
            .split(",")
            .map((area) => area.trim())
            .filter(Boolean),
          websiteIds: websiteIds.map(Number),
          isDefault,
        },
      }),
    { done: t("branchSaved"), refresh: ACCESS_KEYS, onDone: onClose, quiet: true },
  );
  return (
    <Modal title={team.name} onClose={onClose} maxWidth={520}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!Object.keys(wrong).length) void save.run();
        }}
      >
        <p className="muted">{t("branchBody")}</p>
        <TextField label={t("branchAddress")} value={address} onChange={setAddress} autoFocus error={save.fields.address} />
        <TextField
          label={t("branchPhone")}
          hint={t("branchPhoneHint")}
          type="tel"
          value={phone}
          onChange={setPhone}
          error={save.fields.phone}
        />
        <TextField
          label={t("branchAreas")}
          hint={t("branchAreasHint")}
          value={areas}
          onChange={setAreas}
          error={save.fields.areas}
        />
        {websites.length ? (
          <PickList
            legend={t("branchWebsites")}
            hint={t("branchWebsitesHint")}
            items={websites.map((website) => ({ id: String(website.id), name: website.name }))}
            chosen={websiteIds}
            onChange={setWebsiteIds}
            empty=""
          />
        ) : null}
        {save.fields.websiteIds ? <p className="ui-error">{save.fields.websiteIds}</p> : null}
        <label className="ui-check">
          <input
            type="checkbox"
            checked={Boolean(hours)}
            onChange={(event) => setHours(event.target.checked ? usualHours() : null)}
          />
          <span>
            {t("branchOwnHours")}
            <span className="ui-hint" style={{ display: "block" }}>
              {t("branchOwnHoursHint")}
            </span>
          </span>
        </label>
        {hours ? <HoursFields value={hours} errors={wrong} onChange={setHours} /> : null}
        <label className="ui-check">
          <input
            type="checkbox"
            checked={isDefault}
            disabled={branch?.isDefault}
            onChange={(event) => setIsDefault(event.target.checked)}
          />
          <span>
            {t("branchIsDefault")}
            <span className="ui-hint" style={{ display: "block" }}>
              {t("branchIsDefaultHint")} {branch?.isDefault ? t("branchDefaultStays") : null}
            </span>
          </span>
        </label>
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
