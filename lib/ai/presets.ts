import type { ChatJsonFormat } from "@/lib/ai/chat-json";

export const PROVIDER_KINDS = ["anthropic", "openai", "deepseek", "glm", "other"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

type Preset = {
  name: string;
  models: string[];
  baseUrl?: string;
  /** The reply formats it can give, best first. Anthropic is asked through its own library and needs none. */
  formats?: ChatJsonFormat[];
  extraBody?: Record<string, unknown>;
};

export const PRESETS: Record<ProviderKind, Preset> = {
  anthropic: {
    name: "Anthropic",
    models: ["claude-opus-5-6", "claude-haiku-5-5"],
    baseUrl: "https://api.anthropic.com",
  },
  openai: { name: "OpenAI", models: ["gpt-4o-mini"] },
  // Neither of the next two offers json_schema. DeepSeek thinks by default, which a short answer does not need.
  deepseek: {
    name: "DeepSeek",
    models: ["deepseek-flash"],
    baseUrl: "https://api.deepseek.com",
    formats: ["json_object", "plain"],
    extraBody: { thinking: { type: "disabled" } },
  },
  // GLM's thinking cannot be switched off, only turned down.
  glm: {
    name: "GLM",
    models: ["glm-5.3-flash"],
    baseUrl: "https://api.z.ai/api/paas/v4",
    formats: ["json_object", "plain"],
    extraBody: { reasoning_effort: "low" },
  },
  other: { name: "Other", models: [] },
};
