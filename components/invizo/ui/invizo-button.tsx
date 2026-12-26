"use client";

import Link from "next/link";

type Variant = "primary" | "secondary" | "critical" | "ghost";

const VARIANT = { primary: "primary", secondary: undefined, critical: "danger", ghost: "ghost" } as const;

export function InvizoButton({
  children,
  variant = "primary",
  size = "md",
  onClick,
  disabled,
  type = "button",
  style: extStyle,
  ariaLabel,
  title,
  href,
}: {
  children: React.ReactNode;
  variant?: Variant;
  size?: "sm" | "md" | "lg";
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  style?: React.CSSProperties;
  ariaLabel?: string;
  title?: string;
  /** Renders a link that looks like the button, for actions that open another page. */
  href?: string;
}) {
  // The panel's one button (.shell-btn), so every main button has the same height, corners and hover.
  const look = {
    className: "shell-btn ui-btn",
    "data-variant": VARIANT[variant],
    "data-size": size === "md" ? undefined : size,
    style: extStyle,
  };
  if (href && !disabled) {
    return (
      <Link href={href} onClick={onClick} aria-label={ariaLabel} title={title} {...look}>
        {children}
      </Link>
    );
  }
  return (
    <button type={type} disabled={disabled} onClick={onClick} aria-label={ariaLabel} title={title} {...look}>
      {children}
    </button>
  );
}
