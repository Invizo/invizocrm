// Embed: <script src="https://YOUR-APP-HOST/support-widget.js" data-key="wk_..." defer></script>
// Runtime calls go through InvizoSupport("identify" | "logout" | "open" | "close" | "hide" | "show", data); calls made before this file loads are queued.
(function () {
  const W = window;
  const D = document;
  const script = D.currentScript;
  if (!script) return;
  const key = script.getAttribute("data-key") || "";
  if (!/^wk_[A-Za-z0-9_-]{20,40}$/.test(key)) return;
  const origin = new URL(script.src).origin;

  let cfg, words, frame, button, badge, tip, tipTimer, lastPath;
  let identity = null;
  let isOpen = false;
  let hidden = false;
  let ready = false;
  let loaded = false;
  const pending = (W.InvizoSupport && W.InvizoSupport.q) || [];
  const mq = W.matchMedia("(max-width:479px)");
  const baseTitle = D.title;
  const chat =
    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.75 19.36 3.5 20.5l1.14-4.25A8.5 8.5 0 1 1 7.75 19.36z"/></svg>';
  const cross =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const el = (tag, css) => {
    const node = D.createElement(tag);
    node.style.cssText = css;
    return node;
  };
  // Before its page has loaded, the frame still has the host's origin and the browser refuses the message.
  const post = (message) => loaded && frame.contentWindow.postMessage(message, origin);
  // The chat is told whether it is open and which page it is on, for flows that start on a page.
  const tell = () => post({ type: "support-widget:state", open: isOpen, path: location.pathname });

  // Known fields stay at the top level; up to 10 other text, number or true/false values travel as attributes.
  function clean(data) {
    const out = { userId: String(data.userId), attributes: {} };
    let kept = 0;
    Object.keys(data).forEach((k) => {
      const v = data[k];
      if (k === "userId" || v == null) return;
      if (/^(email|name|signature)$/.test(k)) out[k] = String(v);
      else if (/^(string|number|boolean)$/.test(typeof v)) {
        if (kept++ < 10) out.attributes[k] = v;
        else if (kept === 11) console.warn("InvizoSupport: only the first 10 attributes are kept");
      }
    });
    return out;
  }

  function run(args) {
    const cmd = args[0];
    const data = args[1];
    // A single-page host takes the widget off the pages it does not belong on, and puts it back later.
    if (cmd === "hide" || cmd === "show") {
      hidden = cmd === "hide";
      if (hidden) {
        toggle(false);
        D.title = D.title.replace(/^\(\d+\+?\) /, "");
      }
      return refresh();
    }
    if (cmd === "identify" && data && data.userId != null) identity = clean(data);
    else if (cmd === "logout") {
      identity = null;
      toggle(false);
    } else if (cmd === "open") return visible() && toggle(true);
    else if (cmd === "close") return toggle(false);
    else return;
    post({ type: "support-widget:identity", identity });
    refresh();
  }
  W.InvizoSupport = function () {
    if (ready) run(arguments);
    else pending.push(arguments);
  };

  function visible() {
    const p = location.pathname;
    const onPath =
      !cfg.paths.length ||
      cfg.paths.some((r) => (r.slice(-1) === "*" ? p.indexOf(r.slice(0, -1)) === 0 : p === r || p === r + "/"));
    return !hidden && onPath && (!cfg.requireIdentity || !!identity) && (cfg.offlineMode !== "hide" || cfg.inHours);
  }

  function refresh() {
    const show = visible();
    if (!show && isOpen) toggle(false);
    button.style.display = show && cfg.launcher !== "hidden" && !(mq.matches && isOpen) ? "" : "none";
    if (!show || isOpen) tip.style.display = "none";
  }

  function layout() {
    const base =
      "position:fixed;border:1px solid #cbd5e1;background:#fff;z-index:2147483000;box-shadow:0 8px 24px rgba(15,23,42,.18);";
    frame.style.cssText =
      base +
      (mq.matches
        ? "inset:0;width:100%;height:100%;border:0;border-radius:0"
        : cfg.side +
          ":20px;bottom:88px;width:380px;max-width:calc(100vw - 24px);height:600px;max-height:calc(100vh - 110px);border-radius:16px");
    frame.style.display = isOpen ? "block" : "none";
    refresh();
  }

  function face() {
    if (isOpen || cfg.launcher !== "tab") button.innerHTML = isOpen ? cross : chat;
    else button.textContent = cfg.label;
    button.appendChild(badge);
  }

  // Three small beats draw the eye and then stop (under five seconds); none for visitors who ask for less motion.
  const pulse = () =>
    W.matchMedia("(prefers-reduced-motion)").matches || button.animate({ scale: [1, 1.1, 1] }, { duration: 1500, iterations: 3 });

  function setUnread(n) {
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.style.display = n > 0 ? "flex" : "none";
    if (!hidden) D.title = n > 0 ? "(" + n + ") " + baseTitle : baseTitle;
    button.setAttribute("aria-label", n > 0 ? words[2].replace("{n}", n) : words[0]);
  }

  function toggle(open) {
    if (open === isOpen) return;
    isOpen = open;
    if (open) setUnread(0);
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", words[open ? 1 : 0]);
    face();
    layout();
    tell();
    if (open) frame.focus();
    else if (!hidden) button.focus();
  }

  const stored = (value) => {
    try {
      if (value) localStorage.setItem("invizo-greeted", value);
      return localStorage.getItem("invizo-greeted");
    } catch {
      return null;
    }
  };

  // A short, quiet two-note chime when the greeting pops up. Browsers allow sound only after the visitor
  // has clicked or typed on the page, so audio is unlocked on the first interaction and stays silent before it.
  let audio = null;
  const unlockAudio = () => {
    try {
      audio = audio || new (W.AudioContext || W.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
    } catch {
      audio = null;
    }
  };
  ["pointerdown", "keydown"].forEach((t) => W.addEventListener(t, unlockAudio, { once: true, capture: true }));
  function chime() {
    if (!audio || audio.state !== "running") return;
    const now = audio.currentTime;
    [
      [880, 0],
      [1320, 0.12],
    ].forEach(([freq, at]) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(0.12, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.35);
      osc.connect(gain).connect(audio.destination);
      osc.start(now + at);
      osc.stop(now + at + 0.4);
    });
  }

  // The greeting waits on each page, shows at most once a day and never while the chat is open.
  function arm() {
    clearTimeout(tipTimer);
    tip.style.display = "none";
    const today = new Date().toDateString();
    if (!cfg.greeting || stored() === today) return;
    tipTimer = setTimeout(() => {
      if (!visible() || isOpen || stored() === today) return;
      stored(today);
      tip.style.display = "flex";
      chime();
      pulse();
    }, cfg.greeting.seconds * 1000);
  }

  function navigated() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    refresh();
    arm();
    tell();
  }

  function mount(config) {
    cfg = config;
    const side = cfg.side;
    const langs = cfg.languages;
    let lang = langs[0];
    [script.getAttribute("data-lang") || ""]
      .concat(navigator.languages || [])
      .some((l) => langs.indexOf(l.slice(0, 2)) >= 0 && ((lang = l.slice(0, 2)), true));
    cfg.label = cfg.labels[lang];
    // A copy of the settings cached before these existed still gets English.
    words = (cfg.words || {})[lang] || [
      "Open support chat",
      "Close support chat",
      "New support messages: {n}",
      "Dismiss",
      "Support chat",
    ];

    frame = el("iframe", "display:none");
    frame.src = origin + "/widget/k/" + key + "?lang=" + lang;
    frame.title = words[4];
    frame.onload = () => {
      loaded = true;
      tell();
    };

    const tab = cfg.launcher === "tab";
    button = el(
      "button",
      "position:fixed;" +
        side +
        ":20px;bottom:20px;height:56px;min-width:56px;padding:0 " +
        (tab ? "20px" : "0") +
        ";display:grid;place-items:center;border:0;border-radius:" +
        (tab ? "14px" : "50%") +
        ";background:" +
        cfg.accent +
        ";color:#fff;font:600 15px/1 system-ui,sans-serif;cursor:pointer;z-index:2147483000;box-shadow:0 4px 14px rgba(15,23,42,.25)",
    );
    button.type = "button";
    button.setAttribute("aria-label", words[0]);
    button.setAttribute("aria-expanded", "false");
    badge = el(
      "span",
      "position:absolute;top:-4px;right:-4px;min-width:22px;height:22px;padding:0 6px;box-sizing:border-box;display:none;align-items:center;justify-content:center;border-radius:11px;background:#dc2626;color:#fff;font:700 12px/1 system-ui,sans-serif;border:2px solid #fff",
    );
    face();
    button.onclick = () => toggle(!isOpen);

    tip = el(
      "div",
      "position:fixed;" +
        side +
        ":20px;bottom:88px;max-width:280px;display:none;gap:8px;align-items:flex-start;padding:12px 14px;border:1px solid #cbd5e1;border-radius:14px;background:#fff;color:#0f172a;font:14px/1.4 system-ui,sans-serif;z-index:2147483000;box-shadow:0 8px 24px rgba(15,23,42,.18)",
    );
    tip.setAttribute("role", "status");
    if (cfg.greeting) {
      const text = el("button", "all:unset;cursor:pointer;flex:1");
      text.type = "button";
      text.textContent = cfg.greeting.text;
      text.onclick = () => toggle(true);
      const dismiss = el(
        "button",
        "all:unset;cursor:pointer;min-width:24px;height:24px;text-align:center;color:#475569;font-size:18px;line-height:24px",
      );
      dismiss.type = "button";
      dismiss.textContent = "×";
      dismiss.setAttribute("aria-label", words[3]);
      dismiss.onclick = () => (tip.style.display = "none");
      tip.append(text, dismiss);
    }

    mq.addEventListener("change", layout);
    W.addEventListener("message", (event) => {
      const data = event.data;
      if (event.source !== frame.contentWindow || !data) return;
      const type = data.type;
      loaded = true;
      if (type === "support-widget:unread") {
        const n = Number(data.count) || 0;
        if (!isOpen || n === 0) setUnread(n);
      }
      // The widget's own back arrow asks the host to close the panel.
      if (type === "support-widget:close") toggle(false);
      // The chat asks who the host page has signed in.
      if (type === "support-widget:who") post({ type: "support-widget:host", identity });
    });

    // Single-page websites change the path without a load, so the path rules are checked again on every navigation.
    ["pushState", "replaceState"].forEach((name) => {
      const original = history[name];
      history[name] = function () {
        const result = original.apply(this, arguments);
        navigated();
        return result;
      };
    });
    W.addEventListener("popstate", navigated);
    W.addEventListener("keydown", (event) => event.key === "Escape" && !event.defaultPrevented && toggle(false));

    D.body.append(frame, button, tip);
    ready = true;
    pending.splice(0).forEach(run);
    layout();
    navigated();
    pulse();
  }

  // Look and behaviour come from the server, so changing them never needs a new snippet. A refused host gets no widget.
  fetch(origin + "/api/support-widget/" + key + "/config")
    .then((res) => (res.ok ? res.json() : Promise.reject()))
    .then(mount)
    .catch(() => {});
})();
