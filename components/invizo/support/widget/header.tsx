import { useSyncExternalStore } from "react";
import { returnTime } from "@/lib/support/return-time";
import type { PublicTeam } from "@/lib/support/widget-team";
import styles from "../widget.module.css";
import { Icon } from "./icons";
import type { WidgetStrings } from "./shared";

/** "3 hours ago" in the visitor's language. */
export function ago(at: string, lang: string, now = Date.now()) {
  const minutes = Math.max(1, Math.round((now - new Date(at).getTime()) / 60_000));
  const format = new Intl.RelativeTimeFormat(lang, { numeric: "always" });
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 24 * 60) return format.format(-Math.round(minutes / 60), "hour");
  return format.format(-Math.round(minutes / (24 * 60)), "day");
}

const nothing = () => () => {};

/** When the team is next at work, on the visitor's own clock. The server does not know that clock, so it says nothing. */
function TeamBack({ t, lang, at }: { t: WidgetStrings; lang: string; at: string }) {
  const when = useSyncExternalStore(
    nothing,
    () => returnTime(at, lang),
    () => null,
  );
  return when ? t.backAt.replace("{when}", () => when) : null;
}

/** Who answers: the title the website chose, what is true about replies, and teammates if it shows them, else its mark. */
export function Header({
  t,
  lang,
  title,
  replyHint,
  backAt = null,
  team,
  compact,
}: {
  t: WidgetStrings;
  lang: string;
  title: string;
  replyHint: string;
  /** Set while the team is away. */ backAt?: string | null;
  team?: PublicTeam;
  /** One line, once there is a conversation to make room for. */ compact: boolean;
}) {
  const lastActive =
    team && !team.online && team.lastActiveAt
      ? t.lastActive.replace("{when}", () => ago(team.lastActiveAt as string, lang))
      : null;
  return (
    <div className={`${styles.team} ${compact ? styles.compact : ""}`}>
      <div className={styles.teamWords}>
        <h1 className={compact ? styles.srOnly : undefined}>{title}</h1>
        {/* A usual reply time of hours beside "Online now" reads as a contradiction. */}
        {team?.online ? (
          <p>
            <span className={styles.onlineDot} aria-hidden />
            {t.onlineNow}
          </p>
        ) : (
          <p>{backAt ? <TeamBack t={t} lang={lang} at={backAt} /> : replyHint}</p>
        )}
        {/* Counted from the visitor's clock, so the server's rendering may differ by a minute. */}
        {lastActive && !compact ? <p suppressHydrationWarning>{lastActive}</p> : null}
      </div>
      {team?.faces.length ? (
        <span className={styles.faceList} role="img" aria-label={t.teamFaces}>
          {team.faces.map((face, index) => (
            <span key={index} className={styles.face}>
              {face.initial}
              {"image" in face ? (
                // eslint-disable-next-line @next/next/no-img-element -- a teammate's picture can live on any host; initials show when it fails.
                <img
                  ref={(el) => {
                    if (el?.complete && !el.naturalWidth) el.remove();
                  }}
                  src={face.image}
                  alt=""
                  width={36}
                  height={36}
                  referrerPolicy="no-referrer"
                  onError={(e) => e.currentTarget.remove()}
                />
              ) : null}
            </span>
          ))}
        </span>
      ) : (
        <span className={styles.mark}>{Icon.chat}</span>
      )}
    </div>
  );
}
