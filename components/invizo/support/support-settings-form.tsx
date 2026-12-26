"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, PageHeader, SectionNav, StatusChip } from "@/components/invizo/support/layout";
import { useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import {
  focusFirstInvalid,
  HoursFields,
  InheritChoice,
  TargetFields,
  TranslationFields,
  translationState,
} from "@/components/invizo/support/support-settings-fields";
import {
  hoursErrorsText,
  hoursSummaryText,
  targetErrorsText,
  targetsSummaryText,
  translationSummaryText,
  type SupportT,
} from "@/components/invizo/support/support-settings-text";
import { useLocale, useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { formatReference, WEBSITE_CODE } from "@/lib/support/reference";
import type { SupportSettingsView } from "@/lib/support/settings";
import { hoursForm, MAX_RESOLUTION_HOURS, targetsForm, targetsValue, type FieldErrors } from "@/lib/support/settings-form";

const SECTIONS = [
  { id: "identity", label: "settingsSecIdentity" },
  { id: "reference", label: "settingsSecReference" },
  { id: "hours", label: "settingsSecHours" },
  { id: "targets", label: "settingsSecTargets" },
  { id: "resolution", label: "settingsSecResolution" },
  { id: "translation", label: "settingsSecTranslation" },
] as const;
const JSON_HEADERS = { "Content-Type": "application/json" };

/** `custom` says which of the three team defaults this website replaces; the fields keep what was typed either way. */
function initialForm(settings: SupportSettingsView) {
  return {
    code: settings.referenceCode ?? "",
    custom: settings.overrides,
    targets: targetsForm(settings.firstReplyMinutes),
    resolution: targetsForm(settings.resolutionMinutes),
    hours: hoursForm(settings.businessHours),
    translation: settings.translation,
  };
}
type Form = ReturnType<typeof initialForm>;

function identityErrors(t: SupportT, form: Form) {
  const errors: FieldErrors = {};
  if (!WEBSITE_CODE.test(form.code.trim().toUpperCase())) errors.code = t("settingsCodeHelp");
  return errors;
}

type Props = {
  websiteId: number;
  websiteName: string;
  settings: SupportSettingsView;
  canEdit: boolean;
  /** Name, address and archive cards, which save on their own. */
  identity?: React.ReactNode;
  archive?: React.ReactNode;
};

/** What belongs to one website, plus the team defaults it can replace. The rest is under Settings, Support. */
export function SupportSettingsForm({ websiteId, websiteName, settings, canEdit, identity, archive }: Props) {
  const t = useT("supportAdmin");
  const locale = useLocale();
  const router = useRouter();
  const [form, setForm] = useState(() => initialForm(settings));
  const [saved, setSaved] = useState(() => JSON.stringify(initialForm(settings)));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const set = (patch: Partial<Form>) => {
    setStatus(null);
    setForm((current) => ({ ...current, ...patch }));
  };
  const setCustom = (patch: Partial<Form["custom"]>) => set({ custom: { ...form.custom, ...patch } });
  const defaults = settings.workspaceDefaults;

  const dirty = canEdit && JSON.stringify(form) !== saved;
  const errors = identityErrors(t, form);
  const hours = form.custom.hours ? hoursErrorsText(t, form.hours) : {};
  const targets = form.custom.targets ? targetErrorsText(t, form.targets) : {};
  const resolution = form.custom.resolution ? targetErrorsText(t, form.resolution, MAX_RESOLUTION_HOURS) : {};
  const invalid = Object.keys({ ...errors, ...hours, ...targets, ...resolution }).length > 0;
  const translation = translationState(
    t,
    form.custom.translation ? form.translation : defaults.translation,
    settings.translationAvailability,
  );
  useUnsavedChanges(dirty);

  async function save() {
    if (invalid) return focusFirstInvalid();
    setSaving(true);
    setSaveError(null);
    const sent = form;
    const response = await fetch("/api/support/settings", {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        websiteId,
        ...(settings.referenceCodeFixed ? {} : { referenceCode: sent.code }),
        // null follows the workspace.
        firstReplyMinutes: sent.custom.targets ? targetsValue(sent.targets) : null,
        resolutionMinutes: sent.custom.resolution ? targetsValue(sent.resolution) : null,
        businessHours: sent.custom.hours ? sent.hours : null,
        translation: sent.custom.translation ? sent.translation : null,
      }),
    }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    setSaving(false);
    // A failed save leaves every field as typed.
    if (!response?.ok) return setSaveError(data?.error ?? (response ? t("settingsSaveFailed") : t("settingsNoServer")));
    setSaved(JSON.stringify(sent));
    setStatus(t("settingsSaved"));
    router.refresh();
  }

  return (
    <div className="support-page">
      <PageHeader
        title={t("settingsPropTitle")}
        sub={t("settingsPropSub", { websiteName })}
        canEdit={canEdit}
        save={{
          dirty,
          busy: saving,
          error: saveError ?? (dirty && invalid ? t("settingsFixFields") : null),
          onSave: () => void save(),
        }}
      />
      {status ? (
        <p role="status" className="support-muted">
          {status}
        </p>
      ) : null}
      <p className="support-muted">
        {rich(t("settingsPropPointer"), {
          link: (words) => (
            <Link href="/settings/support" className="support-link">
              {words}
            </Link>
          ),
        })}
      </p>

      <SectionNav items={SECTIONS.map((section) => ({ id: section.id, label: t(section.label) }))}>
        {identity}
        <Card id="reference" title={t("settingsSecReference")} sub={t("settingsReferenceSub")} canEdit={canEdit}>
          <label className="support-field">
            {t("settingsCode")}
            <input
              className="support-input support-medium"
              value={form.code}
              maxLength={5}
              readOnly={settings.referenceCodeFixed}
              aria-invalid={Boolean(errors.code)}
              aria-describedby="code-help"
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
            />
            {errors.code ? <span className="support-field-error">{errors.code}</span> : null}
          </label>
          <p id="code-help" className="support-muted">
            {t(settings.referenceCodeFixed ? "settingsCodeFixedHelp" : "settingsCodeFreeHelp", {
              reference: formatReference(form.code, 3),
            })}
          </p>
        </Card>

        <Card id="hours" title={t("settingsSecHours")} sub={t("settingsHoursSubProp")} canEdit={canEdit}>
          <InheritChoice
            name="hours-source"
            label={t("settingsSecHours")}
            custom={form.custom.hours}
            summary={hoursSummaryText(t, defaults.businessHours)}
            onChange={(custom) => setCustom({ hours: custom })}
          />
          {form.custom.hours ? (
            <HoursFields value={form.hours} errors={hours} onChange={(value) => set({ hours: value })} />
          ) : null}
        </Card>

        <Card id="targets" title={t("settingsSecTargets")} sub={t("settingsTargetsSubProp")} canEdit={canEdit}>
          <InheritChoice
            name="targets-source"
            label={t("settingsSecTargets")}
            custom={form.custom.targets}
            summary={targetsSummaryText(t, defaults.firstReplyMinutes)}
            onChange={(custom) => setCustom({ targets: custom })}
          />
          {form.custom.targets ? (
            <TargetFields value={form.targets} errors={targets} onChange={(value) => set({ targets: value })} />
          ) : null}
        </Card>

        <Card id="resolution" title={t("settingsSecResolution")} sub={t("settingsResolutionSubProp")} canEdit={canEdit}>
          <InheritChoice
            name="resolution-source"
            label={t("settingsSecResolution")}
            custom={form.custom.resolution}
            summary={targetsSummaryText(t, defaults.resolutionMinutes)}
            onChange={(custom) => setCustom({ resolution: custom })}
          />
          {form.custom.resolution ? (
            <TargetFields
              value={form.resolution}
              errors={resolution}
              max={MAX_RESOLUTION_HOURS}
              prefix="resolution"
              onChange={(value) => set({ resolution: value })}
            />
          ) : null}
        </Card>

        <Card
          id="translation"
          title={t("settingsSecTranslation")}
          sub={t("settingsTranslationSubProp")}
          actions={<StatusChip tone={translation.tone}>{translation.label}</StatusChip>}
          canEdit={canEdit}
        >
          <InheritChoice
            name="translation-source"
            label={t("settingsSecTranslation")}
            custom={form.custom.translation}
            summary={t("settingsWorkspaceSummary", { summary: translationSummaryText(t, locale, defaults.translation) })}
            onChange={(custom) => setCustom({ translation: custom })}
          />
          {form.custom.translation ? (
            <TranslationFields
              value={form.translation}
              availability={settings.translationAvailability}
              onChange={(value) => set({ translation: value })}
            />
          ) : null}
        </Card>
        {archive}
      </SectionNav>
    </div>
  );
}
