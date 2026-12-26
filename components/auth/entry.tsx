import Link from "next/link";
import type { ReactNode } from "react";

/** Frame of the pages before the app: sign-in, setup, invitation. */
export function Entry({
  title,
  intro,
  wide,
  agency,
  children,
}: {
  title: string;
  intro?: ReactNode;
  wide?: boolean;
  /** Clients know the agency, not the software, so their pages carry its name. */
  agency?: string;
  children?: ReactNode;
}) {
  return (
    <main className="entry">
      {agency ? (
        <span className="entry-brand">{agency}</span>
      ) : (
        <Link href="/" className="entry-brand">
          InvizoCRM
        </Link>
      )}
      <div className="entry-card" data-wide={wide ? "true" : undefined}>
        <h1>{title}</h1>
        {intro ? <p>{intro}</p> : null}
        {children}
      </div>
    </main>
  );
}
