import { DEMO_PHRASE } from "@/lib/settings/env";

/** Imported first by tests of the demo, before anything reads the settings. */
Object.assign(process.env, {
  DEMO_MODE: DEMO_PHRASE,
  APP_URL: "http://localhost:4700",
  ...{ MAP_STYLE_URL: "", GEOCODER_URL: "", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" },
  ...{ MICROSOFT_CLIENT_ID: "", MICROSOFT_CLIENT_SECRET: "" },
});
