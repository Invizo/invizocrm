"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { MessageCircle, Smartphone } from "lucide-react";
import { useNow } from "@/components/crm/use-now";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { replyTemplates } from "@/lib/channels/reply";
import { phoneText } from "@/lib/channels/phone-text";
import { filledTemplate } from "@/lib/channels/templates";
import { textLength } from "@/lib/channels/text-length";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { InboxChannel, InboxDetail, InboxMessage } from "@/lib/support/inbox-types";

/** What a WhatsApp or SMS conversation shows beyond a chat on the website. */

const ICONS = { WHATSAPP: MessageCircle, SMS: Smartphone } as const;

export function ChannelTag({ channel }: { channel: InboxChannel }) {
  const t = useT("channels");
  if (channel === "CHAT") return null;
  const Icon = ICONS[channel];
  return (
    <span className="support-prop" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      <Icon size={12} strokeWidth={2} aria-hidden /> {t(channel === "SMS" ? "short_SMS" : "channel_WHATSAPP")}
    </span>
  );
}

/** The line, the same person's other conversations, and a time that may have gaps. */
export function LineBar({ detail }: { detail: InboxDetail }) {
  const t = useT("channels");
  const format = useFormat();
  const { line, elsewhere } = detail;
  if (!line && !elsewhere.length) return null;
  return (
    <>
      <p className="support-translate-bar">
        {line ? (
          <span>
            {t(`channel_${line.channel}`)}
            {line.number ? <span className="num"> {line.number}</span> : null}
          </span>
        ) : null}
        {elsewhere.map((other) => (
          <Link key={other.id} className="support-link" href={`/support/inbox?ticket=${other.id}`}>
            {t("alsoOn", { channel: t(`channel_${other.channel}`), reference: other.reference })}
          </Link>
        ))}
      </p>
      {line?.gap ? (
        <p className="support-translate-bar" role="status">
          {t("gapInbox", { from: format.dateTime(line.gap.from), to: format.dateTime(line.gap.to) })}
        </p>
      ) : null}
    </>
  );
}

export function Delivery({ message }: { message: InboxMessage }) {
  const t = useT("channels");
  const { delivery, changed } = message;
  if (!delivery && !changed) return null;
  const failed = delivery && ["FAILED", "SKIPPED", "CANCELLED", "UNKNOWN", "HELD"].includes(delivery.state);
  return (
    <span className={failed ? "support-error" : "support-composer-hint"} style={{ display: "block" }}>
      {changed ? t(`changed_${changed}`) : null}
      {delivery ? t(`delivery_${delivery.state}`) : null}
      {failed && delivery.reason ? ` ${delivery.reason}` : null}
    </span>
  );
}

/** Under the reply box: how long free text is allowed, or how many parts the text is charged as. */
export function LineHint({ detail, text }: { detail: InboxDetail; text: string }) {
  const t = useT("channels");
  const format = useFormat();
  const { line } = detail;
  if (!line) return null;
  if (line.channel === "WHATSAPP")
    return <>{line.until ? t("windowUntil", { time: format.dateTime(line.until) }) : t("goesWhatsapp")}</>;
  const { parts, left, unusual } = textLength(phoneText(text));
  if (!parts) return <>{t("goesSms")}</>;
  return (
    <>
      {t("smsParts", { count: parts, left })}
      {unusual.length ? ` ${t("smsUnusual", { characters: unusual.slice(0, 5).join(" ") })}` : ""}
    </>
  );
}

/** Whether a free reply can go out. The window can close while the page is open. */
export function useClosed(detail: InboxDetail) {
  const now = useNow();
  const { line } = detail;
  if (!line) return null;
  return line.closed ?? (line.until && now && new Date(line.until).getTime() <= new Date(now).getTime() ? "window" : null);
}

export function ClosedLine({ detail, closed }: { detail: InboxDetail; closed: "window" | "stopped" | "number" }) {
  const t = useT("channels");
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="ui-notice" data-tone="warning">
      <p>{t(`closed_${closed}`)}</p>
      {closed === "window" ? (
        <button type="button" className="shell-btn" data-size="sm" onClick={() => setChoosing(true)}>
          {t("chooseTemplate")}
        </button>
      ) : null}
      {choosing ? <TemplateDialog detail={detail} onClose={() => setChoosing(false)} /> : null}
    </div>
  );
}

type Templates = Awaited<ReturnType<typeof replyTemplates>>;

function TemplateDialog({ detail, onClose }: { detail: InboxDetail; onClose: () => void }) {
  const t = useT("channels");
  const path = `/api/support/tickets/${detail.id}/template`;
  const query = useQuery({
    queryKey: ["reply-templates", detail.id],
    queryFn: () => request<Templates>(`${path}?websiteId=${detail.websiteId}`),
  });
  return (
    <Modal title={t("sendTemplate")} onClose={onClose}>
      <QueryState query={query} what={t("templates")} lines={3}>
        {(templates) =>
          templates.length ? (
            <TemplateForm templates={templates} path={path} websiteId={detail.websiteId} onClose={onClose} />
          ) : (
            <p>{t("noApproved")}</p>
          )
        }
      </QueryState>
    </Modal>
  );
}

function TemplateForm({
  templates,
  path,
  websiteId,
  onClose,
}: {
  templates: Templates;
  path: string;
  websiteId: number;
  onClose: () => void;
}) {
  const t = useT("channels");
  const router = useRouter();
  const [id, setId] = useState(templates[0].id);
  const [typed, setTyped] = useState<Record<string, string[]>>({});
  const template = templates.find((entry) => entry.id === id) ?? templates[0];
  const values = typed[id] ?? template.values;
  const send = useSave(() => request(path, { method: "POST", body: { websiteId, templateId: id, values } }), {
    done: t("templateQueued"),
    onDone: () => {
      onClose();
      router.refresh();
    },
  });
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void send.run();
      }}
    >
      <SelectField
        label={t("template")}
        value={id}
        onChange={setId}
        options={templates.map((entry) => ({
          value: entry.id,
          label: [entry.name, entry.language].filter(Boolean).join(", "),
        }))}
      />
      {values.map((value, index) => (
        <TextField
          key={`${id}-${index}`}
          label={t("gapNumber", { number: index + 1 })}
          required
          maxLength={500}
          value={value}
          onChange={(next) => setTyped({ ...typed, [id]: values.map((entry, place) => (place === index ? next : entry)) })}
        />
      ))}
      <div>
        <p className="ui-label">{t("asRead")}</p>
        <p dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {filledTemplate(template.text, values)}
        </p>
      </div>
      {send.error ? (
        <p className="ui-error" role="alert">
          {send.error.message}
        </p>
      ) : null}
      <DialogActions onClose={onClose} label={t("send")} disabled={send.busy || values.some((value) => !value.trim())} />
    </form>
  );
}
