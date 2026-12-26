"use client";

import { useState } from "react";
import { DemoActions } from "@/components/demo/demo-actions";
import { authCall } from "@/components/auth/sign-in-form";
import { messageOf } from "@/lib/http/client";

export function StartButton() {
  const [state, setState] = useState<{ busy: string; problem: string }>({ busy: "", problem: "" });
  /** Makes the workspace, then opens the page the visitor chose. */
  const start = async (page: string) => {
    setState({ busy: page, problem: "" });
    try {
      await authCall("/demo/start", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      window.location.assign(page);
    } catch (error) {
      setState({ busy: "", problem: messageOf(error) });
    }
  };
  return (
    <>
      <DemoActions>
        {({ page, name, primary }) => (
          <button
            type="button"
            className="shell-btn"
            data-variant={primary ? "primary" : undefined}
            disabled={state.busy !== ""}
            onClick={() => void start(page)}
          >
            {state.busy === page ? "Preparing your demo" : name}
          </button>
        )}
      </DemoActions>
      <p className="ui-error" role="alert">
        {state.problem}
      </p>
    </>
  );
}
