import sanitize from "sanitize-html";

/**
 * Makes the layout of a received message safe to show. What is stored stays as it was received, so a stricter rule
 * applies to old messages too. The page shows the result in a frame that runs no script and sends no form; this is the
 * first of two walls, not the only one.
 */

export type CleanMail = { html: string; blockedImages: number };
export type CleanOptions = {
  /** Pictures from other servers tell the sender that the message was opened. They are left out unless wanted. */
  images: boolean;
  /** Says where a link really leads when its text names another address. */
  opens?: (host: string) => string;
};

const TEXT_TAGS = `a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del
  details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p
  pre q s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var`
  .split(/\s+/)
  .filter(Boolean);

/** No value that loads something or that a browser may read as more than a value. */
const VALUE = [/^(?!.*(?:url|image|src|expression|var|attr|element)\s*\()[^\\<>{}@]{1,300}$/i];
const STYLES = `background background-color border border-bottom border-bottom-color border-bottom-style border-bottom-width
  border-collapse border-color border-left border-left-color border-left-style border-left-width border-radius border-right
  border-right-color border-right-style border-right-width border-spacing border-style border-top border-top-color
  border-top-style border-top-width border-width clear color direction display float font font-family font-size font-style
  font-variant font-weight height letter-spacing line-height list-style list-style-type margin margin-bottom margin-left
  margin-right margin-top max-height max-width min-height min-width padding padding-bottom padding-left padding-right
  padding-top table-layout text-align text-decoration text-indent text-transform vertical-align white-space width
  word-break word-spacing word-wrap overflow-wrap`
  .split(/\s+/)
  .filter(Boolean);

const LAYOUT = ["align", "valign", "width", "height", "bgcolor", "color", "border", "cellpadding", "cellspacing"];
const SAFE_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

const bare = (text: string) => text.replace(/<[^>]*>/g, "").replace(/&(?:shy|zwnj|zwj);|\p{Cf}/gu, "");
const site = (host: string) =>
  host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
const within = (host: string, wider: string) => host === wider || host.endsWith(`.${wider}`);
const unescape = (text: string) =>
  text.replace(/&(amp|quot|lt|gt|#39);/g, (_, name: string) => ({ amp: "&", quot: '"', lt: "<", gt: ">", "#39": "'" })[name]!);

/** The host a link leads to when its text says something else, or null when nothing is odd about it. */
export function oddHost(href: string, text: string): string | null {
  if (!URL.canParse(href)) return null;
  const { protocol, hostname, username } = new URL(href);
  if (protocol !== "http:" && protocol !== "https:") return null;
  const host = site(hostname);
  const said = bare(text)
    .trim()
    .match(/^(?:https?:\/\/)?(?:[^\s/@]*@)?((?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,})(?=[/:?#\s]|$)/iu)?.[1];
  const strange = host.includes("xn--") || /^[\d.]+$|^\[/.test(host) || Boolean(username);
  if (!said) return strange ? host : null;
  const named = site(said);
  // "Ada.Lovelace" or "invoice.pdf" at the start of a text is no address, but showing where it leads harms nobody.
  return strange || !(within(host, named) || within(named, host)) ? host : null;
}

export function cleanMail(html: string, { images, opens }: CleanOptions): CleanMail {
  let blockedImages = 0;
  const clean = sanitize(html, {
    allowedTags: TEXT_TAGS,
    allowedAttributes: {
      "*": ["style", "dir", "lang", "title", ...LAYOUT],
      a: ["href", "target", "rel"],
      img: ["src", "alt"],
      font: ["face", "size"],
      ...{ td: ["colspan", "rowspan"], th: ["colspan", "rowspan"], ol: ["start", "type"], ul: ["type"] },
    },
    allowedStyles: { "*": Object.fromEntries(STYLES.map((name) => [name, VALUE])) },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    // What stands in a form is text the reader may need. Only what is no text at all goes with its content.
    nonTextTags: ["script", "style", "noscript", "template", "title", "svg", "math", "iframe", "object", "audio", "video"],
    nestingLimit: 100,
    transformTags: {
      a: (tagName, { target: _, rel: __, ...attribs }) => ({
        tagName,
        attribs: attribs.href
          ? { ...attribs, target: "_blank", rel: "noopener noreferrer nofollow" }
          : (attribs as sanitize.Attributes),
      }),
      img: (tagName, { src = "", ...attribs }) => {
        if (SAFE_PICTURE.test(src)) return { tagName, attribs: { ...attribs, src } };
        if (/^https?:\/\//i.test(src)) {
          if (images) return { tagName, attribs: { ...attribs, src } };
          blockedImages += 1;
        }
        // Without its size a picture that is missing leaves no hole in the page.
        return { tagName, attribs: (attribs.alt ? { alt: attribs.alt } : {}) as sanitize.Attributes };
      },
    },
    exclusiveFilter: ({ tag, attribs }) => tag === "img" && !attribs.src && !attribs.alt,
  });
  if (!opens) return { html: clean, blockedImages };
  const marked = clean.replace(
    /(<a\b[^>]*?\bhref="([^"]*)"[^>]*>)([\s\S]*?)(?=<a\b|<\/a>)/g,
    (link, _open: string, href: string, text: string) => {
      const host = oddHost(unescape(href), unescape(text));
      return host ? `${link} <strong>(${sanitize(opens(host), { allowedTags: [], allowedAttributes: {} })})</strong>` : link;
    },
  );
  return { html: marked, blockedImages };
}

/** The page inside the frame. Its rules hold even if something got through the cleaning. */
export const mailPage = (html: string, images: boolean) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
  `img-src data:${images ? " https: http:" : ""}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">` +
  `<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width">` +
  `<style>body{margin:0;padding:16px;background:#fff;color:#18181b;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}` +
  `img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0 0 0 8px;padding-left:12px;border-left:2px solid #d4d4d8}</style>` +
  `</head><body>${html}</body></html>`;
