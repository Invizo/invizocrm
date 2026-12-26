"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PasswordField } from "@/components/auth/password-field";
import { authCall } from "@/components/auth/sign-in-form";
import { TwoStepSetup, type TwoStepWays } from "@/components/auth/two-step-setup";
import { SessionList } from "@/components/settings/session-list";
import { ThemeChoiceButtons } from "@/components/invizo/layout/theme-choice";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { useToast } from "@/components/invizo/ui/toast";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

export function AccountSettings({
  name: savedName,
  email,
  twoStep,
  required,
  ways,
  hint,
  hasPassword,
  locked,
}: {
  name: string;
  email: string;
  twoStep: "off" | "app" | "email";
  required: boolean;
  ways: TwoStepWays;
  hint: string;
  hasPassword: boolean;
  /** Signed in with the company account, which holds name and password. */
  locked: boolean;
}) {
  const t = useT("settings");
  const a = useT("auth");
  const c = useT("common");
  const s = useT("shell");
  const router = useRouter();
  const notify = useToast();
  const [name, setName] = useState(savedName);
  const [passwords, setPasswords] = useState({ currentPassword: "", newPassword: "" });
  const [dialog, setDialog] = useState<"on" | "off" | null>(null);
  const [offPassword, setOffPassword] = useState("");

  const saveName = useSave(() => request("/api/account", { method: "PATCH", body: { name } }), {
    done: c("saved"),
    onDone: () => router.refresh(),
  });
  const savePassword = useSave(() => authCall("/change-password", { ...passwords, revokeOtherSessions: true }), {
    done: a("passwordChanged"),
    onDone: () => setPasswords({ currentPassword: "", newPassword: "" }),
  });
  const stopTwoStep = useSave(() => authCall("/two-factor/disable", { password: hasPassword ? offPassword : undefined }), {
    done: a("twoStepStopped"),
    onDone: () => {
      setDialog(null);
      setOffPassword("");
      router.refresh();
    },
  });
  return (
    <>
      <PageHeader title={t("accountTitle")} subtitle={email} />
      <Card>
        <CardHeader>{t("accountName")}</CardHeader>
        <form
          className="ui-card-body ui-form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveName.run();
          }}
        >
          <TextField
            label={a("yourName")}
            hint={t(locked ? "accountLocked" : "accountNameHint")}
            disabled={locked}
            value={name}
            onChange={setName}
            autoComplete="name"
            required
            error={saveName.fields.name}
          />
          {locked ? null : (
            <div>
              <button
                type="submit"
                className="shell-btn"
                data-variant="primary"
                disabled={saveName.busy || !name.trim() || name === savedName}
              >
                {c("save")}
              </button>
            </div>
          )}
          <div style={{ display: "grid", gap: 6, justifyItems: "start" }}>
            <span className="ui-label">{s("theme")}</span>
            <ThemeChoiceButtons />
            <p className="ui-hint">{t("themeHint")}</p>
          </div>
        </form>
      </Card>
      {locked || !hasPassword ? null : (
        <Card>
          <CardHeader>{t("passwordTitle")}</CardHeader>
          <form
            className="ui-card-body ui-form"
            onSubmit={(event) => {
              event.preventDefault();
              void savePassword.run();
            }}
          >
            <div className="ui-form-row">
              <PasswordField
                label={a("currentPassword")}
                value={passwords.currentPassword}
                onChange={(currentPassword) => setPasswords({ ...passwords, currentPassword })}
                autoComplete="current-password"
              />
              <PasswordField
                label={a("newPassword")}
                hint={hint}
                value={passwords.newPassword}
                onChange={(newPassword) => setPasswords({ ...passwords, newPassword })}
                autoComplete="new-password"
              />
            </div>
            <div>
              <button
                type="submit"
                className="shell-btn"
                disabled={savePassword.busy || !passwords.currentPassword || !passwords.newPassword}
              >
                {a("changePassword")}
              </button>
            </div>
          </form>
        </Card>
      )}
      <Card>
        <CardHeader
          actions={
            twoStep === "off" ? (
              <button type="button" className="shell-btn" onClick={() => setDialog("on")}>
                {a("turnOn")}
              </button>
            ) : required ? null : (
              <button type="button" className="shell-btn" onClick={() => setDialog("off")}>
                {a("turnOff")}
              </button>
            )
          }
        >
          {t("twoStepTitle")}
        </CardHeader>
        <div className="ui-card-body">
          {twoStep === "off"
            ? a("twoStepOff")
            : twoStep === "email"
              ? a("twoStepOnEmail")
              : `${a("twoStepOn")} ${a("twoStepApp")}.`}{" "}
          {required ? a("twoStepRequired") : null}
        </div>
      </Card>
      <Card>
        <CardHeader>{t("mySessions")}</CardHeader>
        <SessionList />
      </Card>
      {dialog === "on" ? (
        <Modal title={a("twoStepTitle")} onClose={() => setDialog(null)}>
          <TwoStepSetup
            email={email}
            ways={ways}
            hasPassword={hasPassword}
            onDone={() => {
              setDialog(null);
              notify(a("twoStepDone"));
              router.refresh();
            }}
          />
        </Modal>
      ) : null}
      {dialog === "off" ? (
        <Modal title={a("turnOff")} onClose={() => setDialog(null)} maxWidth={440}>
          <form
            className="ui-form"
            onSubmit={(event) => {
              event.preventDefault();
              void stopTwoStep.run();
            }}
          >
            <p style={{ margin: 0 }}>{a("turnOffTitle")}</p>
            {hasPassword ? (
              <PasswordField
                label={a("currentPassword")}
                value={offPassword}
                onChange={setOffPassword}
                autoComplete="current-password"
              />
            ) : null}
            <div className="ui-actions" data-align="end">
              <button type="button" className="shell-btn" onClick={() => setDialog(null)}>
                {c("cancel")}
              </button>
              <button type="submit" className="shell-btn" data-variant="danger" disabled={stopTwoStep.busy}>
                {a("turnOff")}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
