"use client";

import { useState } from "react";

const VIEWS = [
  { id: "site", name: "Agency website", src: "/demo/site", text: "What a visitor sees" },
  { id: "crm", name: "CRM", src: "/today", text: "What the agency sees" },
] as const;

/** Both sides at once on a wide screen, one at a time on a phone. */
export function TwoViews() {
  const [shown, setShown] = useState<(typeof VIEWS)[number]["id"]>("site");
  return (
    <div className="demo-views">
      <div className="demo-tabs" role="group" aria-label="View">
        {VIEWS.map(({ id, name }) => (
          <button key={id} type="button" className="shell-btn" aria-pressed={shown === id} onClick={() => setShown(id)}>
            {name}
          </button>
        ))}
      </div>
      {VIEWS.map(({ id, name, src, text }) => (
        <section key={id} data-shown={shown === id}>
          <h2>
            {name} <span className="muted">{text}</span>
          </h2>
          <iframe src={src} title={name} />
        </section>
      ))}
    </div>
  );
}
