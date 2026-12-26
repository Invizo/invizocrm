"use client";

import { useState } from "react";
import { authCall } from "@/components/auth/sign-in-form";
import { messageOf } from "@/lib/http/client";

export function StartButton() {
  const [state, setState] = useState<{ busy: boolean; problem: string }>({ busy: false, problem: "" });
  const start = async () => {
    setState({ busy: true, problem: "" });
    try {
      await authCall("/demo/start", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      window.location.assign("/demo/side-by-side");
    } catch (error) {
      setState({ busy: false, problem: messageOf(error) });
    }
  };
  return (
    <>
      <button type="button" className="shell-btn" data-variant="primary" disabled={state.busy} onClick={() => void start()}>
        {state.busy ? "Preparing your workspace" : "Start the demo"}
      </button>
      <p className="ui-error" role="alert">
        {state.problem}
      </p>
    </>
  );
}
