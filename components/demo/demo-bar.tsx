"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";

const never = () => () => {};

/** On every page of the demo. Strangers type here, so it says what happens to it before they do. */
export function DemoBar() {
  // Side by side, the page around both views already shows it.
  const framed = useSyncExternalStore(
    never,
    () => window.self !== window.top,
    () => false,
  );
  if (framed) return null;
  return (
    <div className="demo-bar" role="note">
      <p>
        <strong>Demo with invented data.</strong> Everything you enter is deleted after a day. Do not enter real personal data.
      </p>
      <Link href="/demo">About this demo</Link>
    </div>
  );
}
