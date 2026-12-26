import type { Messages } from "@/lib/i18n/translate";

/** The public help center of a website. Visitors read it, so nothing here names the product. */
export const help = {
  title: "Help center",
  titleOf: "{name} help center",
  heading: "What do you need help with?",
  search: "Search",
  searchLabel: "Search the help center",
  searchPlaceholder: "A word from your question",
  results: { one: "{count} article about “{query}”", other: "{count} articles about “{query}”" },
  noResults: "No article matches “{query}”",
  noResultsHint: "Try other words, or <home>see all articles</home>.",
  empty: "No articles are published yet.",
  articles: "Articles",
  moreArticles: "More articles",
  allArticles: "All articles",
  updated: "Updated {date}",
  stillStuck: "The answer is not here? <site>Ask {name} on their website</site>.",
  stillStuckPlain: "The answer is not here? Ask {name}.",
  helpful: "Did this article answer your question?",
  yes: "Yes",
  no: "No",
  thanks: "Thank you. {name} sees how often an article helps.",
  notSent: "Your answer was not sent. Try again.",
} satisfies Messages;
