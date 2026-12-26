// Editing a definition as the editor needs it: every change returns a new tree.
import type { Definition, Step, StepType } from "./definition";

export const newId = () => Math.random().toString(36).slice(2, 10);

export function blankStep(type: StepType): Step {
  const id = newId();
  switch (type) {
    case "message":
    case "homes":
    case "viewing":
    case "valuation":
      return { id, type, text: "" };
    case "buttons":
      return {
        id,
        type,
        text: "",
        options: [
          { id: newId(), label: "", steps: [] },
          { id: newId(), label: "", steps: [] },
        ],
      };
    case "ask":
      return { id, type, text: "", detail: "email" };
    case "article":
      return { id, type, articleId: "" };
    case "person":
      return { id, type, priority: null, tag: null };
    default:
      return { id, type };
  }
}

export const withSteps = (definition: Definition, steps: Step[]): Definition => ({ ...definition, steps });

export function moved<T>(list: T[], from: number, by: -1 | 1) {
  const to = from + by;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
