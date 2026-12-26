"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { BrowserNotificationsSection } from "@/components/invizo/support/browser-notifications-section";
import { Card, PageHeader, SectionNav, StatusChip } from "@/components/invizo/support/layout";
import { useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import { SavedRepliesCard, type SavedReply } from "@/components/invizo/support/saved-replies-card";
import {
  focusFirstInvalid,
  HoursFields,
  TargetFields,
  TranslationFields,
  translationState,
} from "@/components/invizo/support/support-settings-fields";
import { AiProvidersCard } from "@/components/invizo/support/ai-providers";
import type { WorkspaceSupportSettings } from "@/lib/support/effective-settings";
import type { ProviderView } from "@/lib/ai/providers";
import { hoursErrorsText, targetErrorsText } from "@/components/invizo/support/support-settings-text";
import { useT } from "@/lib/i18n/client";
import { hoursForm, MAX_RESOLUTION_HOURS, targetsForm, targetsValue } from "@/lib/support/settings-form";
import { SupportConnections } from "@/components/invizo/support/support-connections";
import type { EndpointView } from "@/lib/support/event-endpoints";
import type { TranslationAvailability } from "@/lib/support/translate";

const SECTIONS = [
  { id: "hours", label: "settingsSecHours" },
  { id: "targets", label: "settingsSecTargets" },
  { id: "resolution", label: "settingsSecResolution" },
  { id: "topics", label: "settingsSecTopics" },
  { id: "translation", label: "settingsSecTranslation" },
  { id: "macros", label: "settingsSecMacros" },
  { id: "ai", label: "settingsSecAi" },
  { id: "webhooks", label: "settingsSecWebhooks" },
  { id: "slack", label: "settingsSecSlack" },
  { id: "notifications", label: "settingsSecNotifications" },
] as const;
const JSON_HEADERS = { "Content-Type": "application/json" };

type Settings = Pick<WorkspaceSupportSettings, "targets" | "resolution" | "hours" | "translation" | "agentOnlyTags">;
type Props = {
  settings: Settings;
  availability: TranslationAvailability;
  aiConsent: boolean;
  /** The AI services in their order; null for someone who is not an administrator. */
  providers: ProviderView[] | null;
  replies: SavedReply[];
  websites: { id: number; name: string }[];
  /** How many live websites set each value themselves. */
  custom: { hours: number; targets: number; resolution: number; translation: number };
  /** Webhooks and Slack connections; null for a member who cannot edit Support settings. */
  endpoints: EndpointView[] | null;
  canEdit: boolean;
  canEditReplies: boolean;
};

const initialForm = (settings: Settings) => ({
  hours: hoursForm(settings.hours),
  targets: targetsForm(settings.targets),
  resolution: targetsForm(settings.resolution),
  tags: settings.agentOnlyTags.join(", "),
  translation: settings.translation,
});

function CustomCount({ count }: { count: number }) {
  const t = useT("supportAdmin");
  return (
    <StatusChip tone={count ? "info" : "off"}>{count ? t("settingsDefaultCustom", { count }) : t("settingsDefault")}</StatusChip>
  );
}

/** Settings, Support: what applies to the whole support team and every website. */
export function SupportWorkspaceSettingsForm({
  settings,
  availability,
  aiConsent,
  providers,
  replies,
  websites,
  custom,
  endpoints,
  canEdit,
  canEditReplies,
}: Props) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [form, setForm] = useState(() => initialForm(settings));
  const [saved, setSaved] = useState(() => JSON.stringify(initialForm(settings)));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => {
    setStatus(null);
    setForm((current) => ({ ...current, ...patch }));
  };

  const dirty = canEdit && JSON.stringify(form) !== saved;
  const errors = {
    hours: hoursErrorsText(t, form.hours),
    targets: targetErrorsText(t, form.targets),
    resolution: targetErrorsText(t, form.resolution, MAX_RESOLUTION_HOURS),
  };
  const invalid = Object.keys({ ...errors.hours, ...errors.targets, ...errors.resolution }).length > 0;
  const translation = translationState(t, form.translation, availability);
  useUnsavedChanges(dirty);

  async function save() {
    if (invalid) return focusFirstInvalid();
    setSaving(true);
    setSaveError(null);
    const sent = form;
    const response = await fetch("/api/support/workspace-settings", {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        firstReplyMinutes: targetsValue(sent.targets),
        resolutionMinutes: targetsValue(sent.resolution),
        businessHours: sent.hours,
        agentOnlyTags: sent.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        translation: sent.translation,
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
        title={t("settingsWsTitle")}
        sub={t("settingsWsSub")}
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

      <SectionNav items={SECTIONS.map((section) => ({ id: section.id, label: t(section.label) }))}>
        <Card
          id="hours"
          title={t("settingsSecHours")}
          sub={t("settingsHoursSubWs")}
          actions={<CustomCount count={custom.hours} />}
          canEdit={canEdit}
        >
          <HoursFields value={form.hours} errors={errors.hours} onChange={(hours) => set({ hours })} />
        </Card>

        <Card
          id="targets"
          title={t("settingsSecTargets")}
          sub={t("settingsTargetsSubWs")}
          actions={<CustomCount count={custom.targets} />}
          canEdit={canEdit}
        >
          <TargetFields value={form.targets} errors={errors.targets} onChange={(targets) => set({ targets })} />
        </Card>

        <Card
          id="resolution"
          title={t("settingsSecResolution")}
          sub={t("settingsResolutionSubWs")}
          actions={<CustomCount count={custom.resolution} />}
          canEdit={canEdit}
        >
          <TargetFields
            value={form.resolution}
            errors={errors.resolution}
            max={MAX_RESOLUTION_HOURS}
            prefix="resolution"
            onChange={(resolution) => set({ resolution })}
          />
        </Card>

        <Card id="topics" title={t("settingsSecTopics")} sub={t("settingsTopicsSub")} canEdit={canEdit}>
          <label className="support-field">
            {t("settingsTagsLabel")}
            <input
              className="support-input"
              value={form.tags}
              onChange={(e) => set({ tags: e.target.value })}
              placeholder={t("settingsTagsPlaceholder")}
            />
          </label>
        </Card>

        <Card
          id="translation"
          title={t("settingsSecTranslation")}
          sub={t("settingsTranslationSubWs")}
          actions={
            <span className="support-btn-row">
              <CustomCount count={custom.translation} />
              <StatusChip tone={translation.tone}>{translation.label}</StatusChip>
            </span>
          }
          canEdit={canEdit}
        >
          <TranslationFields
            value={form.translation}
            availability={availability}
            onChange={(value) => set({ translation: value })}
          />
        </Card>

        <SavedRepliesCard replies={replies} websites={websites} canEdit={canEditReplies} />
        <AiProvidersCard allowed={aiConsent} providers={providers} />
        <SupportConnections endpoints={endpoints} websites={websites} />

        <Card id="notifications" title={t("settingsSecNotifications")} sub={t("settingsNotificationsSub")}>
          <BrowserNotificationsSection embedded />
        </Card>
      </SectionNav>
    </div>
  );
}
