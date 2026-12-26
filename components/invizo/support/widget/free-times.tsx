import { useId } from "react";
import { clockWords, dayWords, timeWords } from "@/lib/assistant/acts";
import type { WidgetStrings } from "@/lib/support/widget-strings";
import styles from "../widget.module.css";

type Props = {
  times: string[];
  timeZone: string;
  t: WidgetStrings;
  lang: string;
  disabled?: boolean;
  /** The visitor picks a time; the whole moment is what they say. */
  onTime: (words: string, time: string) => void;
};

/** The free times of an agent, day by day. */
export function FreeTimes({ times, timeZone, t, lang, disabled, onTime }: Props) {
  const id = useId();
  const days = new Map<string, string[]>();
  for (const time of times) {
    const day = dayWords(time, timeZone, lang);
    days.set(day, [...(days.get(day) ?? []), time]);
  }
  return (
    <div role="group" aria-label={t.freeTimes}>
      {[...days].map(([day, moments], index) => (
        <div key={day} role="group" aria-labelledby={`${id}-${index}`}>
          <p id={`${id}-${index}`} className={styles.freeDay}>
            {day}
          </p>
          <div className={styles.choices}>
            {moments.map((time) => (
              <button
                key={time}
                type="button"
                className={styles.choice}
                disabled={disabled}
                onClick={() => onTime(timeWords(time, timeZone, lang), time)}
              >
                {clockWords(time, timeZone, lang)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
