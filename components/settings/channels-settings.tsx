"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { ChannelsView, offeredNumbers } from "@/lib/channels/account";
import type { ChannelTemplate } from "@/lib/channels/templates";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { FIELD_NAMES } from "@/lib/templates/fields";

type Choice = { value: string; label: string };
type Channel = "WHATSAPP" | "SMS";
type Offered = Awaited<ReturnType<typeof offeredNumbers>>;
const KEY = ["channels"];
const PATH = "/api/channels";
/** Meta counts this many free answers a month for each number. */
const FREE_ANSWERS = 1000;

export function ChannelsSettings({ countries }: { countries: Choice[] }) {
  const t = useT("channels");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<ChannelsView>(PATH) });
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <QueryState query={query} what={t("title")}>
        {(state) => (
          <>
            <Trouble state={state} />
            <Account state={state} countries={countries} />
            {state.account || state.numbers.length ? <Numbers state={state} /> : null}
            {state.account || state.templates.length ? <Templates state={state} /> : null}
            <Rules />
          </>
        )}
      </QueryState>
    </>
  );
}

function Trouble({ state: { account, held } }: { state: ChannelsView }) {
  const t = useT("channels");
  const format = useFormat();
  const hide = useSave(() => request(`${PATH}/gap`, { method: "DELETE" }), { refresh: [KEY] });
  if (!account) return null;
  return (
    <>
      {account.problem ? (
        <div className="ui-notice" data-tone="danger" role="status">
          <p>
            <strong>{t("stopped")}</strong> {account.problem.text} {t(`fix_${account.problem.kind}` as "fix_key")}{" "}
            {held ? (
              <Link className="link" href="/settings/outbox">
                {t("waiting", { count: held })}
              </Link>
            ) : null}
          </p>
        </div>
      ) : null}
      {account.gap ? (
        <div className="ui-notice" data-tone="warning" role="status">
          <p>{t("gap", { from: format.dateTime(account.gap.from), to: format.dateTime(account.gap.to) })}</p>
          <button type="button" className="shell-btn" data-size="sm" disabled={hide.busy} onClick={() => void hide.run()}>
            {t("gapSeen")}
          </button>
        </div>
      ) : null}
    </>
  );
}

function Account({ state, countries }: { state: ChannelsView; countries: Choice[] }) {
  const t = useT("channels");
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const check = useSave(() => request(`${PATH}/check`, { method: "POST" }), { done: t("checked"), refresh: [KEY] });
  const remove = useSave(() => request(PATH, { method: "DELETE" }), { done: t("removed"), refresh: [KEY] });
  const { account } = state;
  const names = account?.countries.map((code) => countries.find((entry) => entry.value === code)?.label ?? code) ?? [];
  return (
    <Card>
      <CardHeader
        actions={
          account ? (
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen(true)}>
              {t("change")}
            </button>
          ) : null
        }
      >
        {t("account")}
      </CardHeader>
      <div className="ui-card-body ui-form dev-service">
        {account ? (
          <>
            <dl>
              <Fact label={t("state")}>
                <StatusPill tone={account.problem ? "danger" : "success"}>
                  {t(account.problem ? "stateProblem" : "stateOn")}
                </StatusPill>
              </Fact>
              <Fact label={t("key")}>{account.keyHint}</Fact>
              {account.balance === null ? null : (
                <Fact label={t("balance")}>{format.money(account.balance, account.currency ?? "USD")}</Fact>
              )}
              <Fact label={t("countries")}>{format.list(names)}</Fact>
              <Fact label={t("lastNotice")}>{account.lastNoticeAt ? format.ago(account.lastNoticeAt) : t("noNotice")}</Fact>
              {account.checkedAt ? <Fact label={t("lastCheck")}>{format.ago(account.checkedAt)}</Fact> : null}
            </dl>
            <div className="ui-actions">
              <button type="button" className="shell-btn" data-size="sm" disabled={check.busy} onClick={() => void check.run()}>
                {t("checkNow")}
              </button>
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                data-variant="ghost"
                disabled={remove.busy}
                onClick={async () => {
                  if (await askFirst(t("removeQuestion"), t("disconnect"))) void remove.run();
                }}
              >
                {t("disconnect")}
              </button>
            </div>
          </>
        ) : (
          <>
            <p>{t("intro")}</p>
            <ol className="crm-steps">
              <li>{t("step1")}</li>
              <li>{t("step2")}</li>
              <li>{t("step3")}</li>
              <li>{t("step4")}</li>
            </ol>
            <p className="ui-hint">{t("costs")}</p>
            <div>
              <button type="button" className="shell-btn" data-variant="primary" onClick={() => setOpen(true)}>
                {t("connect")}
              </button>
            </div>
          </>
        )}
      </div>
      {open ? <AccountForm state={state} countries={countries} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd style={{ overflowWrap: "anywhere" }}>{children}</dd>
  </div>
);

function AccountForm({ state, countries, onClose }: { state: ChannelsView; countries: Choice[]; onClose: () => void }) {
  const t = useT("channels");
  const { account } = state;
  const [apiKey, setApiKey] = useState("");
  const [publicKey, setPublicKey] = useState(account?.publicKey ?? "");
  const [chosen, setChosen] = useState<string[]>(account?.countries ?? (state.country ? [state.country] : []));
  const save = useSave(() => request(PATH, { method: "POST", body: { apiKey, publicKey, countries: chosen } }), {
    done: t("saved"),
    refresh: [KEY],
    onDone: onClose,
  });
  const labelOf = (code: string) => countries.find((entry) => entry.value === code)?.label ?? code;
  return (
    <Modal title={t(account ? "changeTitle" : "connectTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField
          label={t("apiKey")}
          hint={account ? t("apiKeyKept", { hint: account.keyHint }) : t("apiKeyHint")}
          type="password"
          autoComplete="off"
          required={!account}
          value={apiKey}
          onChange={setApiKey}
          error={save.fields.apiKey}
        />
        <TextField
          label={t("publicKey")}
          hint={t("publicKeyHint")}
          autoComplete="off"
          required
          value={publicKey}
          onChange={setPublicKey}
          error={save.fields.publicKey}
        />
        <SelectField
          label={t("addCountry")}
          hint={t("countriesHint")}
          value=""
          onChange={(code) => code && setChosen([...chosen, code])}
          options={[
            { value: "", label: t("chooseCountry") },
            ...countries.filter((entry) => entry.value && !chosen.includes(entry.value)),
          ]}
          error={save.fields.countries}
        />
        {chosen.length ? (
          <ul className="ui-actions crm-plain" aria-label={t("countries")}>
            {chosen.map((code) => (
              <li key={code}>
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  aria-label={t("removeCountry", { name: labelOf(code) })}
                  onClick={() => setChosen(chosen.filter((entry) => entry !== code))}
                >
                  {labelOf(code)} <span aria-hidden>×</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={t("checkAndSave")} disabled={save.busy || !chosen.length} />
      </form>
    </Modal>
  );
}

function Numbers({ state }: { state: ChannelsView }) {
  const t = useT("channels");
  const [adding, setAdding] = useState(false);
  return (
    <Card>
      <CardHeader
        actions={
          state.account && state.websites.length ? (
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setAdding(true)}>
              {t("addNumber")}
            </button>
          ) : null
        }
      >
        {t("numbers")}
      </CardHeader>
      {state.websites.length ? null : (
        <div className="ui-card-body">
          <p>
            {t("needWebsite")}{" "}
            <Link className="link" href="/settings/websites">
              {t("addWebsite")}
            </Link>
          </p>
        </div>
      )}
      {state.numbers.length ? (
        <ul className="ui-rows">
          {state.numbers.map((number) => (
            <NumberRow key={number.id} number={number} state={state} />
          ))}
        </ul>
      ) : state.websites.length ? (
        <div className="ui-card-body">
          <p className="muted">{t("noNumbers")}</p>
        </div>
      ) : null}
      {adding ? <AddNumber state={state} onClose={() => setAdding(false)} /> : null}
    </Card>
  );
}

const TONES = { ready: "success", waiting: "warning", refused: "danger" } as const;

function NumberRow({ number, state }: { number: ChannelsView["numbers"][number]; state: ChannelsView }) {
  const t = useT("channels");
  const format = useFormat();
  const [testing, setTesting] = useState(false);
  const path = `${PATH}/numbers/${number.id}`;
  const change = useSave((body: { botEnabled?: boolean; websiteId?: number }) => request(path, { method: "PATCH", body }), {
    done: t("numberSaved"),
    refresh: [KEY],
  });
  const remove = useSave(() => request(path, { method: "DELETE" }), { done: t("numberRemoved"), refresh: [KEY] });
  const website = state.websites.find((entry) => entry.id === number.websiteId);
  const gone = number.stateText === "gone";
  return (
    <li>
      <div className="ui-form" style={{ width: "100%" }}>
        <div className="ui-actions">
          <strong className="num">{number.number}</strong>
          <span className="muted">{[t(`channel_${number.channel}`), number.name].filter(Boolean).join(", ")}</span>
          <StatusPill tone={TONES[number.state as keyof typeof TONES] ?? "warning"}>
            {t(gone ? "number_gone" : (`number_${number.state}` as "number_ready"))}
          </StatusPill>
        </div>
        {number.state === "waiting" ? <p className="ui-hint">{t("waitingHint")}</p> : null}
        {number.channel === "WHATSAPP" ? (
          <p className="ui-hint">
            {t("month", { count: format.number(number.sentThisMonth), free: format.number(FREE_ANSWERS) })}
            {number.quality ? ` ${t("quality", { quality: number.quality.toLowerCase() })}` : ""}
          </p>
        ) : (
          <p className="ui-hint">{t("monthSms", { count: format.number(number.sentThisMonth) })}</p>
        )}
        {state.websites.length > 1 ? (
          <SelectField
            label={t("website")}
            value={String(number.websiteId)}
            disabled={change.busy}
            onChange={(id) => void change.run({ websiteId: Number(id) })}
            options={state.websites.map((entry) => ({ value: String(entry.id), label: entry.name }))}
          />
        ) : null}
        {number.canReceive ? (
          <Check
            label={t("botAnswers")}
            hint={t(website?.botOn ? "botHint" : "botOff")}
            checked={number.botEnabled}
            disabled={change.busy}
            onChange={(botEnabled) => void change.run({ botEnabled })}
          />
        ) : (
          <p className="ui-hint">{t("sendOnly")}</p>
        )}
        {change.error ? (
          <p className="ui-error" role="alert">
            {change.error.message}
          </p>
        ) : null}
        <div className="ui-actions">
          {number.state === "ready" && state.account ? (
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setTesting(true)}>
              {t("test")}
            </button>
          ) : null}
          <button
            type="button"
            className="shell-btn"
            data-size="sm"
            data-variant="ghost"
            disabled={remove.busy}
            onClick={async () => {
              if (await askFirst(t("removeNumberQuestion", { number: number.number }), t("removeNumber"))) void remove.run();
            }}
          >
            {t("removeNumber")}
          </button>
        </div>
      </div>
      {testing ? <TestMessage number={number} onClose={() => setTesting(false)} /> : null}
    </li>
  );
}

function TestMessage({ number, onClose }: { number: ChannelsView["numbers"][number]; onClose: () => void }) {
  const t = useT("channels");
  const [to, setTo] = useState("");
  const send = useSave(() => request(`${PATH}/numbers/${number.id}/test`, { method: "POST", body: { to } }), {
    done: t("testQueued"),
    onDone: onClose,
  });
  return (
    <Modal title={t("test")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send.run();
        }}
      >
        <TextField
          label={t("yourPhone")}
          hint={t(number.channel === "WHATSAPP" ? "testWhatsapp" : "testSms", { number: number.number })}
          type="tel"
          autoComplete="tel"
          required
          value={to}
          onChange={setTo}
          error={send.fields.to ?? (send.error ? send.error.message : undefined)}
        />
        <DialogActions onClose={onClose} label={t("send")} disabled={send.busy || !to.trim()} />
      </form>
    </Modal>
  );
}

function AddNumber({ state, onClose }: { state: ChannelsView; onClose: () => void }) {
  const t = useT("channels");
  const [websiteId, setWebsiteId] = useState(String(state.websites[0]?.id ?? ""));
  const [chosen, setChosen] = useState("");
  const [bot, setBot] = useState(false);
  const query = useQuery({
    queryKey: [...KEY, "offered"],
    queryFn: () => request<Offered>(`${PATH}/numbers`),
    staleTime: 0,
    gcTime: 0,
  });
  const add = useSave((body: object) => request(`${PATH}/numbers`, { method: "POST", body }), {
    done: t("numberAdded"),
    refresh: [KEY],
    onDone: onClose,
  });
  return (
    <Modal title={t("addNumber")} onClose={onClose}>
      <QueryState query={query} what={t("numbers")} lines={3}>
        {({ sms, whatsapp }) => {
          const options = [
            ...whatsapp.map((entry) => ({
              ...{ value: `WHATSAPP ${entry.number}`, name: [t("channel_WHATSAPP"), entry.name].filter(Boolean).join(", ") },
              ...{ number: entry.number, off: false, note: entry.ready ? "" : t("waitingHint"), receives: true, taken: false },
            })),
            ...sms.map((entry) => ({
              ...{ value: `SMS ${entry.number}`, name: t("channel_SMS"), number: entry.number, off: !entry.canSend },
              note: !entry.canSend ? t("cannotSend") : !entry.canReceive ? t("sendOnly") : entry.taken ? t("takenHint") : "",
              ...{ receives: entry.canReceive, taken: entry.taken },
            })),
          ];
          const picked = options.find((option) => option.value === chosen);
          if (!options.length) return <p>{t("noneOffered")}</p>;
          return (
            <form
              className="ui-form"
              onSubmit={async (event) => {
                event.preventDefault();
                if (!picked) return;
                if (picked.taken && !(await askFirst(t("takeQuestion", { number: picked.number }), t("takeOver")))) return;
                const channel = picked.value.split(" ")[0] as Channel;
                void add.run({
                  ...{ channel, number: picked.number, websiteId: Number(websiteId) },
                  ...{ botEnabled: bot && picked.receives, takeOver: picked.taken },
                });
              }}
            >
              <fieldset className="pick-list">
                <legend className="ui-label">{t("offered")}</legend>
                <div>
                  {options.map((option) => (
                    <label key={option.value} className="ui-check">
                      <input
                        type="radio"
                        name="number"
                        checked={chosen === option.value}
                        disabled={option.off}
                        onChange={() => setChosen(option.value)}
                      />
                      <span>
                        <span className="num">{option.number}</span> <span className="muted">{option.name}</span>
                        {option.note ? (
                          <span className="ui-hint" style={{ display: "block" }}>
                            {option.note}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <SelectField
                label={t("website")}
                hint={t("websiteHint")}
                value={websiteId}
                onChange={setWebsiteId}
                options={state.websites.map((entry) => ({ value: String(entry.id), label: entry.name }))}
              />
              {!picked || picked.receives ? (
                <Check label={t("botAnswers")} hint={t("botHint")} checked={bot} onChange={setBot} />
              ) : null}
              {add.error ? (
                <p className="ui-error" role="alert">
                  {add.error.message}
                </p>
              ) : null}
              <DialogActions onClose={onClose} label={t("connectNumber")} disabled={add.busy || !picked} />
            </form>
          );
        }}
      </QueryState>
    </Modal>
  );
}

const TEMPLATE_TONES: Record<string, "success" | "warning" | "danger"> = { approved: "success", refused: "danger" };

function Templates({ state }: { state: ChannelsView }) {
  const t = useT("channels");
  const [open, setOpen] = useState<ChannelTemplate | null>(null);
  return (
    <Card>
      <CardHeader>{t("templates")}</CardHeader>
      <div className="ui-card-body">
        <p className="ui-hint">{t("templatesHint")}</p>
      </div>
      {state.templates.length ? (
        <ul className="ui-rows">
          {state.templates.map((template) => (
            <li key={template.id}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <p>
                  <strong style={{ overflowWrap: "anywhere" }}>{template.name}</strong>{" "}
                  <span className="muted">{template.language}</span>{" "}
                  <StatusPill tone={TEMPLATE_TONES[template.state ?? ""] ?? "warning"}>
                    {t(
                      template.state === "approved"
                        ? "template_approved"
                        : template.state === "refused"
                          ? "template_refused"
                          : template.state === "paused"
                            ? "template_paused"
                            : "template_waiting",
                    )}
                  </StatusPill>
                </p>
                <p className="muted" style={{ whiteSpace: "pre-wrap" }}>
                  {template.text}
                </p>
                {template.reason ? <p className="ui-hint">{template.reason}</p> : null}
              </div>
              {template.fields.length ? (
                <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen(template)}>
                  {t("fillGaps")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="ui-card-body">
          <p className="muted">{t("noTemplates")}</p>
        </div>
      )}
      {open ? <TemplateFields template={open} onClose={() => setOpen(null)} /> : null}
    </Card>
  );
}

function TemplateFields({ template, onClose }: { template: ChannelTemplate; onClose: () => void }) {
  const t = useT("channels");
  const words = useT("templates");
  const [fields, setFields] = useState(template.fields);
  const save = useSave(() => request(`${PATH}/templates/${template.id}`, { method: "PATCH", body: { fields } }), {
    done: t("fieldsSaved"),
    refresh: [KEY],
    onDone: onClose,
  });
  return (
    <Modal title={template.name} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p style={{ whiteSpace: "pre-wrap" }}>{template.text}</p>
        {fields.map((field, index) => (
          <SelectField
            key={index}
            label={t("gapNumber", { number: index + 1 })}
            value={field}
            onChange={(value) => setFields(fields.map((entry, place) => (place === index ? value : entry)))}
            options={[
              { value: "", label: t("byHand") },
              ...FIELD_NAMES.map((name) => ({ value: name, label: words(`field_${name.replace(".", "_") as "contact_name"}`) })),
            ]}
          />
        ))}
        {save.error ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={t("saveFields")} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function Rules() {
  const t = useT("channels");
  return (
    <Card>
      <CardHeader>{t("rules")}</CardHeader>
      <div className="ui-card-body">
        <ul className="crm-plain">
          <li>{t("rule1")}</li>
          <li>{t("rule2")}</li>
          <li>{t("rule3")}</li>
          <li>{t("rule4")}</li>
        </ul>
      </div>
    </Card>
  );
}
