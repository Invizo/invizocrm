import type { ReactNode } from "react";

type Action = { page: string; name: string; primary: boolean };

/** The two ways into the demo, each with a line that says what opens. */
export function DemoActions({ started, children }: { started?: boolean; children: (action: Action) => ReactNode }) {
  return (
    <div className="demo-actions">
      <div>
        {children({ page: "/demo/side-by-side", name: started ? "Continue the demo" : "Start the demo", primary: true })}
        <span>Opens the website and the CRM together</span>
      </div>
      <div>
        {children({ page: "/today", name: "Open only the CRM", primary: false })}
        <span>Opens what the agent sees, without the website</span>
      </div>
    </div>
  );
}
