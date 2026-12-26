"use client";

import { C } from "@/lib/invizo/tokens";

export function Divider() {
  return (
    <div
      style={{
        borderBottom: `1px solid ${C.borderLight}`,
        margin: "16px 0",
      }}
    />
  );
}
