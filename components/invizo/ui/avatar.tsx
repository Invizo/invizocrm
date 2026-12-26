import { initialsOf } from "@/lib/text/initials";

/** Photo or initials. The name is beside it wherever it is used, so it is hidden from screen readers. */
export function Avatar({ name, src, size = 32 }: { name: string; src?: string | null; size?: number }) {
  return (
    <span
      className="ui-avatar"
      data-initials={src ? undefined : initialsOf(name)}
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- signed storage addresses change with every request */}
      {src ? <img src={src} alt="" width={size} height={size} /> : null}
    </span>
  );
}
