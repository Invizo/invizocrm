"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { DialogActions } from "@/components/settings/dialog-actions";
import { Card, StatusChip } from "@/components/invizo/support/layout";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { PRESETS, PROVIDER_KINDS, type ProviderKind } from "@/lib/ai/presets";
import type { ProviderView } from "@/lib/ai/providers";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

type Props = {
  allowed: boolean;
  /** Null for someone who is not an administrator. */
  providers: ProviderView[] | null;
};

/** Which AI services the workspace uses, and the switch without which nothing is sent to any of them. */
export function AiProvidersCard({ allowed, providers }: Props) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [open, setOpen] = useState<ProviderView | "new" | null>(null);
  const refresh = () => router.refresh();
  const agree = useSave((next: boolean) => request("/api/support/ai-consent", { method: "PUT", body: { allowed: next } }), {
    done: (_, next) => t(next ? "aiAllowed" : "aiStopped"),
    onDone: refresh,
  });
  const order = useSave((ids: string[]) => request("/api/support/ai-providers", { method: "PUT", body: { ids } }), {
    done: t("aiOrderSaved"),
    onDone: refresh,
  });
  const remove = useSave((id: string) => request(`/api/support/ai-providers/${id}`, { method: "DELETE" }), {
    done: t("aiRemoved"),
    onDone: refresh,
  });
  const list = providers ?? [];
  const move = (from: number, to: number) => {
    const ids = list.map((provider) => provider.id);
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id);
    order.run(ids);
  };
  const running = allowed && (providers === null || list.length > 0);
  return (
    <Card
      id="ai"
      title={t("settingsSecAi")}
      sub={t("aiSub")}
      actions={
        <StatusChip tone={running ? "ok" : "off"}>{t(running ? "aiOn" : allowed ? "aiNoProvider" : "aiNotAllowed")}</StatusChip>
      }
    >
      {providers === null ? (
        <p className="support-muted">{t("aiAdminOnly")}</p>
      ) : (
        <>
          {list.length ? (
            <ol className="support-rows">
              {list.map((provider, index) => (
                <li key={provider.id}>
                  <div className="support-rows-main">
                    <span className="support-rows-title">{provider.name}</span>
                    <span className="support-muted">
                      {t(index ? "aiRowNext" : "aiRowFirst", { model: provider.model, hint: provider.keyHint })}
                    </span>
                  </div>
                  <RowMenu
                    label={t("aiActionsFor", { name: provider.name })}
                    actions={[
                      { label: t("aiChange"), onSelect: () => setOpen(provider) },
                      ...(index ? [{ label: t("aiEarlier"), onSelect: () => move(index, index - 1) }] : []),
                      ...(index < list.length - 1 ? [{ label: t("aiLater"), onSelect: () => move(index, index + 1) }] : []),
                      {
                        label: t("aiRemove"),
                        danger: true,
                        onSelect: async () => {
                          if (await askFirst(t("aiRemoveConfirm", { name: provider.name }), t("aiRemove")))
                            remove.run(provider.id);
                        },
                      },
                    ]}
                  />
                </li>
              ))}
            </ol>
          ) : (
            <p className="support-muted">{t("aiEmpty")}</p>
          )}
          <div className="support-btn-row">
            <button type="button" className="shell-btn" onClick={() => setOpen("new")}>
              {t("aiAdd")}
            </button>
          </div>
          <label className="support-check">
            <input
              type="checkbox"
              checked={agree.busy ? !allowed : allowed}
              disabled={agree.busy}
              onChange={(event) => agree.run(event.target.checked)}
            />
            <span>
              {t("aiAgree")}
              <small>{t("aiAgreeNote")}</small>
            </span>
          </label>
        </>
      )}
      {open ? (
        <ProviderDialog
          provider={open === "new" ? null : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            refresh();
          }}
        />
      ) : null}
    </Card>
  );
}

function ProviderDialog({
  provider,
  onClose,
  onSaved,
}: {
  provider: ProviderView | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT("supportAdmin");
  const models = useId();
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "anthropic");
  const [name, setName] = useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [model, setModel] = useState(provider?.model ?? PRESETS.anthropic.models[0]);
  const [apiKey, setApiKey] = useState("");
  const save = useSave(
    () =>
      request(provider ? `/api/support/ai-providers/${provider.id}` : "/api/support/ai-providers", {
        method: provider ? "PATCH" : "POST",
        body: {
          kind,
          model,
          ...(kind === "other" ? { name: name.trim() || undefined, baseUrl } : {}),
          ...(apiKey.trim() ? { apiKey } : {}),
        },
      }),
    { done: t("aiSaved"), onDone: onSaved },
  );
  const choose = (next: ProviderKind) => {
    setKind(next);
    setModel(PRESETS[next].models[0] ?? "");
  };
  const elsewhere = save.error && !Object.keys(save.fields).length ? save.error.message : null;
  return (
    <Modal title={provider ? t("aiChange") : t("aiAdd")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.run(undefined);
        }}
      >
        <SelectField
          label={t("aiKind")}
          value={kind}
          onChange={(value) => choose(value as ProviderKind)}
          options={PROVIDER_KINDS.map((id) => ({ value: id, label: id === "other" ? t("aiOther") : PRESETS[id].name }))}
        />
        {kind === "other" ? (
          <>
            <TextField label={t("aiName")} value={name} onChange={setName} error={save.fields.name} maxLength={60} />
            <TextField
              label={t("aiAddress")}
              value={baseUrl}
              onChange={setBaseUrl}
              error={save.fields.baseUrl}
              hint={t("aiAddressHint")}
              type="url"
              required
            />
          </>
        ) : null}
        <TextField
          label={t("aiModel")}
          value={model}
          onChange={setModel}
          error={save.fields.model}
          hint={kind === "anthropic" ? t("aiModelHintAnthropic") : undefined}
          list={models}
          spellCheck={false}
          autoComplete="off"
          required
        />
        <datalist id={models}>
          {PRESETS[kind].models.map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
        <TextField
          label={t("aiKey")}
          value={apiKey}
          onChange={setApiKey}
          error={save.fields.apiKey}
          hint={provider ? t("aiKeyStored", { hint: provider.keyHint }) : t("aiKeyHint")}
          type="password"
          autoComplete="off"
          required={!provider}
        />
        {elsewhere ? (
          <p role="alert" className="support-error">
            {elsewhere}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
