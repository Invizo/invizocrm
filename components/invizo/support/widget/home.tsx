"use client";

import { shownBody } from "@/lib/support/widget-strings";
import type { VisitorConversation } from "@/lib/support/visitor-home";
import { useEffect, useRef, useState } from "react";
import styles from "../widget.module.css";
import { ago } from "./header";
import type { Article, WidgetStrings } from "./shared";

type Search =
  { state: "idle" } | { state: "loading" } | { state: "failed"; message: string } | { state: "done"; articles: Article[] };

type Props = {
  t: WidgetStrings;
  lang: string;
  helpBase: string;
  search: (query: string) => Promise<Article[]>;
  /** The visitor's own earlier conversations; empty when none can be shown to be theirs. */
  loadConversations: () => Promise<VisitorConversation[]>;
  onOpen: (id: string) => void;
  onNewMessage: () => void;
  describe: (error: unknown) => string;
};

export function Home({ t, lang, helpBase, search, loadConversations, onOpen, onNewMessage, describe }: Props) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Search>({ state: "idle" });
  const [conversations, setConversations] = useState<VisitorConversation[]>([]);
  const asked = useRef(0);
  const load = useRef(loadConversations);

  useEffect(() => {
    let gone = false;
    // Without a list the rest of Home still works, so a failure here is quiet.
    load
      .current()
      .then((found) => {
        if (!gone) setConversations(found);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  async function run() {
    const text = query.trim();
    if (!text) return setResult({ state: "idle" });
    const turn = ++asked.current;
    setResult({ state: "loading" });
    try {
      const articles = await search(text);
      if (turn === asked.current) setResult({ state: "done", articles });
    } catch (error) {
      if (turn === asked.current) setResult({ state: "failed", message: describe(error) });
    }
  }

  return (
    <div className={styles.home}>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <label className={styles.field}>
          {t.searchHelp}
          <span className={styles.searchRow}>
            <input
              className={styles.input}
              type="search"
              value={query}
              maxLength={200}
              placeholder={t.searchPlaceholder}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value) {
                  asked.current += 1;
                  setResult({ state: "idle" });
                }
              }}
            />
            <button type="submit" className={styles.btn} disabled={!query.trim() || result.state === "loading"}>
              {t.search}
            </button>
          </span>
        </label>
      </form>
      <div aria-live="polite" className={styles.results}>
        {result.state === "loading" ? <p className={styles.quiet}>{t.searching}</p> : null}
        {result.state === "failed" ? (
          <>
            <p className={styles.failed}>
              {t.searchFailed}
              {result.message === t.errGeneric ? "" : ` ${result.message}`}
            </p>
            <div className={styles.row}>
              <button type="button" className={styles.btn} onClick={() => void run()}>
                {t.tryAgain}
              </button>
              <a className={styles.link} href={helpBase} target="_blank" rel="noopener noreferrer">
                {t.opensHelp}
              </a>
            </div>
          </>
        ) : null}
        {result.state === "done" && !result.articles.length ? (
          <>
            <p>{t.noResults}</p>
            <div>
              <button type="button" className={styles.btn} onClick={onNewMessage}>
                {t.askTeam}
              </button>
            </div>
          </>
        ) : null}
        {result.state === "done" && result.articles.length ? (
          <ul className={styles.list}>
            {result.articles.map((a) => (
              <li key={a.id}>
                <a href={`${helpBase}/articles/${a.slug}`} target="_blank" rel="noopener noreferrer">
                  <strong>{a.title}</strong>
                  <span>{a.snippet}</span>
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {/* Above the history, which can be long. */}
      <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={onNewMessage}>
        {t.newMessage}
      </button>
      {conversations.length ? (
        <section>
          <h2>{t.yourConversations}</h2>
          <ul className={styles.list}>
            {conversations.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => onOpen(c.id)}>
                  <strong>{c.subject}</strong>
                  {c.preview ? (
                    <span>
                      {c.preview.from === "visitor" ? `${t.you}: ` : ""}
                      {shownBody(c.preview, t)}
                    </span>
                  ) : null}
                  <span suppressHydrationWarning>
                    {[ago(c.at, lang), c.solved ? t.closedLabel : null].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
