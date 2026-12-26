// The editor's try-out of a draft, held entirely in the browser: it may import nothing that stores or sends.
import { STEP_NAMES, type Definition, type HomesFilter } from "./definition";
import { after, answer, choose, optionNamed, start, type Turn, type WaitingStep } from "./engine";

export type PreviewLine = { from: "flow" | "visitor" | "state"; text: string };
export type Preview = {
  lines: PreviewLine[];
  at: WaitingStep | null;
  error: string | null;
};

const VIEWING: PreviewLine = {
  from: "state",
  text: "A real chat would now offer free times of the property, ask for a name and an email or phone number where they are missing, and book after a clear yes. With no property or no free time, it hands the conversation to a person.",
};
const VALUATION: PreviewLine = {
  from: "state",
  text: "A real chat would now ask where the home is, offer free times of the people who value homes there, ask for a name and an email or phone number where they are missing, and book after a clear yes. For an address nobody visits, it saves the wish and hands the conversation to a person.",
};
const REFUSED = {
  email: "That is not an email address, so the step asks again.",
  phone: "That is not a phone number, so the step asks again.",
  name: "That does not look like a name, so the chatbot or the team answers it and the question stays.",
};

/** The properties a step shows, as its fields say it. */
export function homesInWords({ purpose, area, bedrooms, maxPrice }: HomesFilter) {
  const filters = [
    area?.trim() ? `in ${area.trim()}` : "",
    bedrooms ? `with at least ${bedrooms} ${bedrooms === 1 ? "bedroom" : "bedrooms"}` : "",
    maxPrice ? `up to ${maxPrice.toLocaleString("en")}` : "",
  ];
  const kind = purpose
    ? `published properties ${purpose === "SALE" ? "for sale" : "to rent"}`
    : "the newest published properties";
  return [kind, ...filters].filter(Boolean).join(" ");
}

function append(lines: PreviewLine[], turn: Turn, titles: Record<string, string>): Preview {
  const said = turn.says.flatMap((say): PreviewLine[] => {
    if ("text" in say) return [{ from: "flow", text: say.text || `(${STEP_NAMES.message}: no text yet)` }];
    if ("homes" in say)
      return [
        { from: "flow", text: say.homes.text || `(${STEP_NAMES.homes}: no text yet)` },
        { from: "state", text: `A real chat would show ${homesInWords(say.homes)}, up to five of them.` },
      ];
    const title = titles[say.articleId];
    return [
      {
        from: "flow",
        text: title ? `Shared article: ${title}` : "(An article that is not published: visitors would not see it)",
      },
    ];
  });
  const outcome = turn.outcome;
  if ("waiting" in outcome) {
    const lead = outcome.waiting.type === "viewing" ? [VIEWING] : outcome.waiting.type === "valuation" ? [VALUATION] : [];
    return { lines: [...lines, ...said, ...lead], at: outcome.waiting, error: null };
  }
  let state = "The flow finishes here.";
  if (outcome.end === "BOT") state = "A real chat would now be answered by the bot.";
  if (outcome.end === "HANDED") {
    const { priority, tag } = outcome.step;
    const extra = [priority ? `priority ${priority.toLowerCase()}` : "", tag?.trim() ? `tag “${tag.trim()}”` : ""]
      .filter(Boolean)
      .join(", ");
    state = `A real chat would be handed to a person here${extra ? `, with ${extra}` : ""}.`;
  }
  return { lines: [...lines, ...said, { from: "state", text: state }], at: null, error: null };
}

export const previewStart = (definition: Definition, titles: Record<string, string>) => append([], start(definition), titles);

export function previewPress(
  definition: Definition,
  preview: Preview,
  optionId: string,
  titles: Record<string, string>,
): Preview {
  const result = preview.at ? choose(definition, preview.at.id, optionId) : null;
  return result ? append([...preview.lines, { from: "visitor", text: result.label }], result.turn, titles) : preview;
}

/** The try-out books nothing, so it steps past the viewing or the valuation visit as if one had been booked. */
export function previewBooked(definition: Definition, preview: Preview, titles: Record<string, string>): Preview {
  const type = preview.at?.type;
  const turn = type === "viewing" || type === "valuation" ? after(definition, preview.at!.id) : null;
  const text = type === "valuation" ? "The valuation visit is booked." : "The viewing is booked.";
  return turn ? append([...preview.lines, { from: "state", text }], turn, titles) : preview;
}

export function previewType(definition: Definition, preview: Preview, text: string, titles: Record<string, string>): Preview {
  const step = preview.at;
  const value = text.trim();
  if (!step || !value) return preview;
  if (step.type === "ask") {
    const result = answer(definition, step.id, value);
    if (!result) return preview;
    if ("invalid" in result) return { ...preview, error: REFUSED[result.invalid] };
    return append([...preview.lines, { from: "visitor", text: value }], result.turn, titles);
  }
  const option = step.type === "buttons" ? optionNamed(step, value) : null;
  if (option) return previewPress(definition, preview, option.id, titles);
  return {
    lines: [
      ...preview.lines,
      { from: "visitor", text: value },
      { from: "state", text: "This matches no button. The chatbot or the team answers it, and the buttons stay." },
    ],
    at: step,
    error: null,
  };
}
