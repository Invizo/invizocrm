/**
 * Turns the article editor's HTML back into the markdown subset that `renderMarkdown` shows, which is what
 * articles are stored as. The public help site, search and the bot all read that markdown.
 */
import TurndownService from "turndown";

const service = new TurndownService({
  headingStyle: "atx",
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  emDelimiter: "*",
  strongDelimiter: "**",
});
// The help renderer has no backslash escapes, so any added would be shown to readers.
service.escape = (text) => text;
service.remove(["script", "style"]);
// The help renderer shows no images.
service.addRule("images", { filter: "img", replacement: () => "" });

// `renderMarkdown` shows # as the second heading level: the page title is the first.
service.addRule("headings", {
  filter: ["h1", "h2", "h3", "h4", "h5", "h6"],
  replacement: (content, node) =>
    `\n\n${"#".repeat(Math.min(3, Math.max(1, Number(node.nodeName[1]) - 1)))} ${content.trim()}\n\n`,
});
service.addRule("pre", {
  filter: "pre",
  replacement: (_content, node) => `\n\n\`\`\`\n${(node.textContent ?? "").replace(/\n+$/, "")}\n\`\`\`\n\n`,
});
service.addRule("listItem", {
  filter: "li",
  replacement: (content, node) => {
    const parent = node.parentNode as Element;
    const marker = parent.nodeName === "OL" ? `${Array.prototype.indexOf.call(parent.children, node) + 1}.` : "-";
    return `${marker} ${content.trim().replace(/\n+/g, "\n  ")}${node.nextSibling ? "\n" : ""}`;
  },
});
service.addRule("lineBreak", { filter: "br", replacement: () => "\n" });

export function htmlToMarkdown(html: string) {
  return service
    .turndown(html)
    .replace(/ /g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The first part of a draft, tidied so that nothing cut in half shows as markdown while it is written out. */
export function partialMarkdown(source: string) {
  let text = source
    .trimEnd()
    // A link is shown once it is whole.
    .replace(/\[[^\]]*(\](\([^)]*)?)?$/, "")
    // A heading or list marker still waiting for its words.
    .replace(/(^|\n)[ \t]*(#{1,3}|[-*]|\d+[.)]|\*\*)$/, "$1")
    .replace(/ \*\*$/, "")
    .trimEnd();
  if ((text.match(/\*\*/g)?.length ?? 0) % 2) text += "**";
  if ((text.replace(/```/g, "").match(/`/g)?.length ?? 0) % 2) text += "`";
  return text;
}
