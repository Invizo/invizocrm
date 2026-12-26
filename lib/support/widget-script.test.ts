import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

type Node = {
  tag: string;
  style: { cssText: string; display: string };
  attrs: Record<string, string>;
  children: Node[];
  innerHTML: string;
  textContent: string;
  src?: string;
  onclick?: () => void;
  onload?: () => void;
  contentWindow?: { postMessage: (m: unknown) => void };
};

const CONFIG = {
  accent: "#112233",
  launcher: "bubble",
  side: "right",
  languages: ["en", "de"],
  labels: { en: "Support", de: "Hilfe" },
  offlineMode: "form",
  inHours: true,
  greeting: null as { seconds: number; text: string } | null,
  paths: [] as string[],
  requireIdentity: false,
};

/** Runs the built script in a hand-made page. `before` plays the host page's inline script that ran first. */
async function load(
  config: Partial<typeof CONFIG>,
  options: {
    path?: string;
    before?: (w: Record<string, unknown>) => void;
    languages?: string[];
    status?: number;
    reduceMotion?: boolean;
    /** The chat page inside the frame has not loaded yet. */ slowFrame?: boolean;
    onAnimate?: (options: { iterations?: number }) => void;
  } = {},
) {
  const sent: { type: string; [k: string]: unknown }[] = [];
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const timers: { fn: () => void; ms: number }[] = [];
  const store = new Map<string, string>();
  const warnings: string[] = [];
  const body: Node[] = [];
  const el = (tag: string): Node => {
    const node: Node & Record<string, unknown> = {
      tag,
      style: { cssText: "", display: "" },
      attrs: {},
      children: [],
      innerHTML: "",
      textContent: "",
    };
    Object.defineProperty(node.style, "cssText", {
      set(v: string) {
        node.style.display = /display:none/.test(v) ? "none" : "";
      },
      get: () => "",
    });
    node.setAttribute = (k: string, v: string) => (node.attrs[k] = v);
    node.appendChild = (c: Node) => node.children.push(c);
    node.append = (...c: Node[]) => node.children.push(...c);
    node.focus = () => undefined;
    node.animate = (_frames: unknown, timing: { iterations?: number }) => options.onAnimate?.(timing);
    if (tag === "iframe") node.contentWindow = { postMessage: (m: unknown) => sent.push(m as never) };
    return node;
  };
  const location = { pathname: options.path ?? "/" };
  const history = {
    pushState(_s: unknown, _t: string, path: string) {
      location.pathname = path;
    },
    replaceState() {},
  };
  const window: Record<string, unknown> = {
    matchMedia: (query: string) => ({
      matches: Boolean(options.reduceMotion) && query.includes("reduced-motion"),
      addEventListener() {},
    }),
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
  };
  options.before?.(window);
  let fetched = "";
  const context = {
    window,
    location,
    history,
    URL,
    Promise,
    Object,
    String,
    Number,
    Date,
    document: {
      currentScript: {
        src: "https://crm.example/support-widget.js",
        getAttribute: (n: string) => (n === "data-key" ? `wk_${"k".repeat(24)}` : null),
      },
      createElement: el,
      body: { append: (...n: Node[]) => body.push(...n) },
      title: "Host",
    },
    navigator: { languages: options.languages ?? ["en-US"] },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    console: { warn: (m: string) => warnings.push(m) },
    setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    clearTimeout: () => undefined,
    fetch: async (url: string) => {
      fetched = url;
      return { ok: (options.status ?? 200) === 200, json: async () => ({ ...CONFIG, ...config }) };
    },
  };
  vm.runInNewContext(readFileSync("public/support-widget.js", "utf8"), context);
  await new Promise((r) => setImmediate(r));
  const [frame, button, tip] = body;
  if (!options.slowFrame) frame?.onload?.();
  const call = (...args: unknown[]) => (window.InvizoSupport as (...a: unknown[]) => void)(...args);
  const fromFrame = (data: unknown) => listeners.message.forEach((fn) => fn({ source: frame.contentWindow, data }));
  return {
    frame,
    button,
    tip,
    sent,
    call,
    fromFrame,
    history,
    timers,
    warnings,
    fetched: () => fetched,
    mounted: body.length === 3,
    flush: () => new Promise((r) => setImmediate(r)),
  };
}

const stub = (calls: unknown[][]) => (w: Record<string, unknown>) => {
  const fn = Object.assign(() => undefined, { q: calls.map((c) => c) });
  w.InvizoSupport = fn;
};

test("embed script: calls queued before load run once the widget is ready", async () => {
  const page = await load(
    { requireIdentity: true },
    { before: stub([["identify", { userId: 1042, email: "ada@acme.test", plan: "Pro", signature: "abc" }]]) },
  );
  assert.match(page.fetched(), /\/api\/support-widget\/wk_k+\/config$/);
  assert.equal(page.button.style.display, "", "identified before load, so the launcher shows");
  page.fromFrame({ type: "support-widget:who" });
  await page.flush();
  const host = page.sent.find((m) => m.type === "support-widget:host");
  // The object comes from another realm, so it is compared by value.
  assert.deepEqual(JSON.parse(JSON.stringify(host?.identity)), {
    userId: "1042",
    email: "ada@acme.test",
    signature: "abc",
    attributes: { plan: "Pro" },
  });
});

test("embed script: require identity hides the launcher until identify, and logout hides it again", async () => {
  const page = await load({ requireIdentity: true });
  assert.equal(page.button.style.display, "none");
  page.call("open");
  assert.equal(page.frame.style.display, "none", "open does nothing while the widget is hidden");
  page.call("identify", { userId: "u1" });
  assert.equal(page.button.style.display, "");
  page.call("open");
  assert.equal(page.frame.style.display, "block");
  page.call("logout");
  assert.deepEqual([page.button.style.display, page.frame.style.display], ["none", "none"]);
  assert.deepEqual(
    page.sent
      .filter((m) => m.type === "support-widget:identity")
      .map((m) => m.identity && (m.identity as { userId: string }).userId),
    ["u1", null],
  );
});

test("embed script: nothing is posted to the frame before its page has loaded", async () => {
  const page = await load({}, { slowFrame: true });
  page.call("identify", { userId: "u1" });
  page.call("open");
  assert.equal(page.sent.length, 0, "the browser would refuse it and warn in the host's console");
  page.frame.onload?.();
  assert.deepEqual(
    page.sent.map((m) => m.type),
    ["support-widget:state"],
  );
  page.fromFrame({ type: "support-widget:who" });
  assert.equal(
    (page.sent.at(-1)?.identity as { userId: string }).userId,
    "u1",
    "the chat asks once it runs, so the early call is not lost",
  );
});

test("embed script: more than 10 attributes keeps the first 10 and warns", async () => {
  const page = await load({});
  page.call("identify", {
    userId: "u1",
    ...Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`a${i}`, i])),
    nested: { x: 1 },
  });
  const identity = page.sent.at(-1)?.identity as { attributes: Record<string, number> };
  assert.equal(Object.keys(identity.attributes).length, 10);
  assert.equal(page.warnings.length, 1);
});

test("embed script: hidden launcher opens from the host, tab launcher shows the label in the visitor's language", async () => {
  const hidden = await load({ launcher: "hidden" });
  assert.equal(hidden.button.style.display, "none");
  hidden.call("open");
  assert.deepEqual([hidden.frame.style.display, hidden.button.style.display], ["block", "none"]);
  hidden.call("close");
  assert.equal(hidden.frame.style.display, "none");
  const tab = await load({ launcher: "tab" }, { languages: ["de-DE", "en"] });
  assert.equal(tab.button.textContent, "Hilfe");
  assert.match(tab.frame.src ?? "", /\?lang=de$/);
  const fallback = await load({ launcher: "tab" }, { languages: ["ja-JP"] });
  assert.equal(fallback.button.textContent, "Support");
});

test("embed script: path rules apply on load and on in-page navigation", async () => {
  const page = await load({ paths: ["/pricing", "/docs/*"] }, { path: "/pricing" });
  assert.equal(page.button.style.display, "");
  page.call("open");
  page.history.pushState(null, "", "/blog");
  assert.deepEqual([page.button.style.display, page.frame.style.display], ["none", "none"]);
  page.history.pushState(null, "", "/docs/api");
  assert.equal(page.button.style.display, "");
  const excluded = await load({ paths: ["/pricing"] }, { path: "/" });
  assert.equal(excluded.button.style.display, "none");
});

test("embed script: outside hours with hide there is no launcher; a refused host mounts nothing", async () => {
  const away = await load({ offlineMode: "hide", inHours: false });
  assert.equal(away.button.style.display, "none");
  const open = await load({ offlineMode: "hide", inHours: true });
  assert.equal(open.button.style.display, "");
  const refused = await load({}, { status: 403 });
  assert.equal(refused.mounted, false);
});

test("embed script: greeting shows once a day and not while the chat is open", async () => {
  const page = await load({ greeting: { seconds: 20, text: "Need a hand?" } });
  assert.equal(page.timers.at(-1)?.ms, 20_000);
  assert.equal(page.tip.style.display, "none");
  page.timers.at(-1)?.fn();
  assert.equal(page.tip.style.display, "flex");
  const armed = page.timers.length;
  page.history.pushState(null, "", "/next");
  assert.equal(page.tip.style.display, "none");
  assert.equal(page.timers.length, armed, "already greeted today, so no new timer");

  const busy = await load({ greeting: { seconds: 5, text: "Hi" } });
  busy.call("open");
  busy.timers.at(-1)?.fn();
  assert.equal(busy.tip.style.display, "none");
});

test("embed script: hide takes the widget off the page until show, and keeps it off across navigation", async () => {
  const page = await load({ greeting: { seconds: 5, text: "Hi" } });
  page.call("open");
  page.call("hide");
  assert.deepEqual([page.button.style.display, page.frame.style.display, page.tip.style.display], ["none", "none", "none"]);
  page.history.pushState(null, "", "/dashboard");
  page.timers.at(-1)?.fn();
  page.call("open");
  assert.deepEqual([page.button.style.display, page.frame.style.display, page.tip.style.display], ["none", "none", "none"]);
  page.call("show");
  assert.deepEqual([page.button.style.display, page.frame.style.display], ["", "none"]);
});

test("embed script: a hide queued before load leaves no launcher", async () => {
  const page = await load({}, { before: stub([["hide"]]) });
  assert.equal(page.button.style.display, "none");
});

test("embed script: the bubble pulses a few times on load, and not for visitors who ask for less motion", async () => {
  for (const reduce of [false, true]) {
    const runs: { iterations?: number }[] = [];
    await load({}, { reduceMotion: reduce, onAnimate: (options) => runs.push(options) });
    assert.deepEqual(
      runs.map((r) => r.iterations),
      reduce ? [] : [3],
    );
  }
});
