// Walks a flow. It reads a definition and answers what happens next; it stores and sends nothing.
import type {
  AskStep,
  ButtonsStep,
  Definition,
  Detail,
  HomesStep,
  PersonStep,
  Step,
  ValuationStep,
  ViewingStep,
} from "./definition";

export type Say = { stepId: string; text: string } | { stepId: string; articleId: string } | { stepId: string; homes: HomesStep };
/** A step that books a visit: it asks its own questions, one after the other, before the flow goes on. */
export type VisitStep = ViewingStep | ValuationStep;
export type WaitingStep = ButtonsStep | AskStep | VisitStep;
export type Outcome = { waiting: WaitingStep } | { end: "FINISHED" | "BOT" } | { end: "HANDED"; step: PersonStep };
export type Turn = { says: Say[]; outcome: Outcome };

export function locate(list: Step[], id: string): { list: Step[]; index: number; step: Step } | null {
  for (const [index, step] of list.entries()) {
    if (step.id === id) return { list, index, step };
    if (step.type !== "buttons") continue;
    for (const option of step.options) {
      const found = locate(option.steps, id);
      if (found) return found;
    }
  }
  return null;
}

function run(list: Step[], from: number): Turn {
  const says: Say[] = [];
  for (const step of list.slice(from)) {
    switch (step.type) {
      case "message":
        says.push({ stepId: step.id, text: step.text });
        break;
      case "article":
        says.push({ stepId: step.id, articleId: step.articleId });
        break;
      case "homes":
        says.push({ stepId: step.id, homes: step });
        break;
      case "buttons":
      case "ask":
      case "viewing":
      case "valuation":
        says.push({ stepId: step.id, text: step.text });
        return { says, outcome: { waiting: step } };
      case "bot":
        return { says, outcome: { end: "BOT" } };
      case "person":
        return { says, outcome: { end: "HANDED", step } };
      case "end":
        return { says, outcome: { end: "FINISHED" } };
    }
  }
  return { says, outcome: { end: "FINISHED" } };
}

export const start = (definition: Definition) => run(definition.steps, 0);

/** A press on a button of the step the flow is waiting at; null when that step offers no such button. */
export function choose(definition: Definition, stepId: string, optionId: string): { label: string; turn: Turn } | null {
  const step = locate(definition.steps, stepId)?.step;
  const option = step?.type === "buttons" ? step.options.find((o) => o.id === optionId) : undefined;
  if (!option) return null;
  return { label: option.label, turn: option.restart ? start(definition) : run(option.steps, 0) };
}

/** Typing a button's own words is the same as pressing it. */
export function optionNamed(step: ButtonsStep, text: string) {
  const wanted = text.trim().toLowerCase();
  return step.options.find((o) => o.label.trim().toLowerCase() === wanted) ?? null;
}

export const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.trim().length <= 200;

/** A question or a whole sentence is no name: whoever writes one wants an answer, not to be called that. */
export const isName = (value: string) => value.trim().length > 0 && value.trim().length <= 80 && !/[?？\n]/.test(value);

/** Whether a text could be a phone number at all. The server reads it properly, with the workspace's country. */
const phoneLike = (value: string) =>
  /^[+()\d\s./-]{6,30}$/.test(value.trim()) && value.replace(/\D/g, "").length >= 6 ? value.trim() : null;

type Invalid = { invalid: Exclude<Detail, "answer"> };

/**
 * The visitor's reply to a question. An address, number or name that cannot be one is refused, and the flow stays where
 * it is. `readPhone` gives the number to keep, or null when it is none.
 */
export function answer(
  definition: Definition,
  stepId: string,
  value: string,
  readPhone: (value: string) => string | null = phoneLike,
): { question: string; value: string; turn: Turn } | Invalid | null {
  const found = locate(definition.steps, stepId);
  if (found?.step.type !== "ask") return null;
  const { detail, text } = found.step;
  let kept: string | null = value.trim();
  if (detail === "email") kept = isEmail(value) ? kept.toLowerCase() : null;
  if (detail === "phone") kept = readPhone(value);
  if (detail === "name") kept = isName(value) ? kept : null;
  if (kept === null) return { invalid: detail as Invalid["invalid"] };
  return { question: text, value: kept, turn: after(definition, stepId) as Turn };
}

/** What follows a step once it is done; null when the flow has no such step. */
export function after(definition: Definition, stepId: string): Turn | null {
  const found = locate(definition.steps, stepId);
  return found && run(found.list, found.index + 1);
}
