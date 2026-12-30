/**
 * @typedef MetaTagDefinition
 * @property {('link'|'meta')} tag - the type of meta tag element
 * @property {{string:string}|null} props - the inner key/values of a meta tag
 * @property {string|null} content - Text content to be injected between tags. If null self-closing.
 */

const DEFAULT_TITLE = "Atlas";
const DEFAULT_DESCRIPTION = "Your private workspace for documents and chat";
const DEFAULT_ICON = "/atlas-app.ico";
const DEFAULT_TOUCH_ICON = "/atlas-app-180.png";
const DEFAULT_MANIFEST_ICONS = [
  { src: "/atlas-app-192.png", sizes: "192x192", type: "image/png" },
  { src: "/atlas-app-512.png", sizes: "512x512", type: "image/png" },
];

/** Titles the upstream product saved as its own default. Nobody chose these. */
const UPSTREAM_DEFAULT_TITLES = [
  "AnythingLLM",
  "AnythingLLM | Your personal LLM trained on anything",
];

/** The saved title, or null when nobody chose it. */
const chosenTitle = (title) =>
  UPSTREAM_DEFAULT_TITLES.includes(title) ? null : title;

/** Addresses that browsers, bookmarks and older installs still ask for. */
const LEGACY_ICONS = {
  "/favicon.ico": DEFAULT_ICON,
  "/favicon.png": "/atlas-app-192.png",
};

/**
 * This class serves the default index.html page that is not present when built in production.
 * and therefore this class should not be called when in development mode since it is unused.
 * All this class does is basically emulate SSR for the meta-tag generation of the root index page.
 * Since we are an SPA, we can just render the primary page and the known entrypoints for the index.{js,css}
 * we can always start at the right place and dynamically load in lazy-loaded as we typically normally would
 * and we dont have any of the overhead that would normally come with having the rewrite the whole app in next or something.
 * Lastly, this class is singleton, so once instantiate the same reference is shared for as long as the server is alive.
 * the main function is `.generate()` which will return the index HTML. These settings are stored in the #customConfig
 * static property and will not be reloaded until the page is loaded AND #customConfig is explicitly null. So anytime a setting
 * for meta-props is updated you should get this singleton class and call `.clearConfig` so the next page load will show the new props.
 */
class MetaGenerator {
  name = "MetaGenerator";

  /** @type {MetaGenerator|null} */
  static _instance = null;

  /** @type {MetaTagDefinition[]|null} */
  #customConfig = null;

  constructor() {
    if (MetaGenerator._instance) return MetaGenerator._instance;
    MetaGenerator._instance = this;
  }

  #log(text, ...args) {
    console.log(`\x1b[36m[${this.name}]\x1b[0m ${text}`, ...args);
  }

  /**
   * @param {{title: string|null, faviconURL: string|null}} settings - what the user saved, if anything
   * @returns {MetaTagDefinition[]}
   */
  #metaTags({ title, faviconURL }) {
    const pageTitle = title ?? DEFAULT_TITLE;
    return [
      { tag: "title", props: null, content: pageTitle },
      { tag: "meta", props: { name: "title", content: pageTitle } },
      {
        tag: "meta",
        props: { name: "description", content: DEFAULT_DESCRIPTION },
      },

      // <!-- Facebook -->
      { tag: "meta", props: { property: "og:type", content: "website" } },
      { tag: "meta", props: { property: "og:title", content: pageTitle } },
      {
        tag: "meta",
        props: { property: "og:description", content: DEFAULT_DESCRIPTION },
      },

      // <!-- Twitter -->
      { tag: "meta", props: { property: "twitter:card", content: "summary" } },
      { tag: "meta", props: { property: "twitter:title", content: pageTitle } },
      {
        tag: "meta",
        props: {
          property: "twitter:description",
          content: DEFAULT_DESCRIPTION,
        },
      },

      {
        tag: "link",
        props: { rel: "icon", href: this.#validUrl(faviconURL, DEFAULT_ICON) },
      },
      {
        tag: "link",
        props: {
          rel: "apple-touch-icon",
          href: this.#validUrl(faviconURL, DEFAULT_TOUCH_ICON),
        },
      },

      // PWA specific tags
      {
        tag: "meta",
        props: { name: "mobile-web-app-capable", content: "yes" },
      },
      {
        tag: "meta",
        props: { name: "apple-mobile-web-app-capable", content: "yes" },
      },
      {
        tag: "meta",
        props: {
          name: "apple-mobile-web-app-status-bar-style",
          content: "black-translucent",
        },
      },
      { tag: "link", props: { rel: "manifest", href: "/manifest.json" } },
    ];
  }

  /**
   * HTML-escapes a value for safe insertion into attribute values or text content.
   * Meta values (e.g. meta_page_title/meta_page_favicon) are operator-controlled but
   * must never be able to break out of the attribute or element context they land in.
   * @param {any} value
   * @returns {string}
   */
  #escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * Assembles Meta tags as one large string
   * @param {MetaTagDefinition[]} tagArray
   * @returns {string}
   */
  #assembleMeta() {
    const output = [];
    for (const tag of this.#customConfig) {
      let htmlString;
      htmlString = `<${tag.tag} `;

      if (tag.props !== null) {
        for (const [key, value] of Object.entries(tag.props))
          htmlString += `${this.#escapeHtml(key)}="${this.#escapeHtml(value)}" `;
      }

      if (tag.content) {
        htmlString += `>${this.#escapeHtml(tag.content)}</${tag.tag}>`;
      } else {
        htmlString += `>`;
      }
      output.push(htmlString);
    }
    return output.join("\n");
  }

  /** The saved icon. Only one of Atlas itself is used. For another one, the browser would contact that address. */
  #validUrl(faviconUrl, fallback) {
    if (!faviconUrl) return fallback;
    try {
      const url = new URL(faviconUrl);
      const own =
        /^data:image\//i.test(url.href) ||
        (/^https?:$/.test(url.protocol) &&
          /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname) &&
          url.port === String(process.env.SERVER_PORT || 3001));
      return own ? url.toString() : fallback;
    } catch {
      return fallback;
    }
  }

  /**
   * The title and icon the user saved. The upstream default title counts as not saved.
   * @returns {Promise<{title: string|null, faviconURL: string|null}>}
   */
  async #savedSettings() {
    const { SystemSettings } = require("../../models/systemSettings");
    const title = await SystemSettings.getValueOrFallback(
      { label: "meta_page_title" },
      null
    );
    const faviconURL = await SystemSettings.getValueOrFallback(
      { label: "meta_page_favicon" },
      null
    );
    return {
      title: chosenTitle(title),
      faviconURL,
    };
  }

  async #fetchConfg() {
    this.#log(`fetching custom meta tag settings...`);
    this.#customConfig = this.#metaTags(await this.#savedSettings());
    return this.#customConfig;
  }

  /**
   * Clears the current config so it can be refetched on the server for next render.
   */
  clearConfig() {
    this.#customConfig = null;
  }

  /**
   *
   * @param {import('express').Response} response
   * @param {number} code
   */
  async generate(response, code = 200) {
    const legacyIcon = LEGACY_ICONS[response.req?.path];
    if (legacyIcon) return response.redirect(legacyIcon);

    if (this.#customConfig === null) await this.#fetchConfg();
    // Generated SPA pages bypass express.static's frame protection.
    response.setHeader("X-Frame-Options", "DENY");
    response.status(code).send(`
       <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta charset="UTF-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            ${this.#assembleMeta()}
            <script type="module" crossorigin src="/index.js"></script>
            <link rel="stylesheet" href="/index.css">
          </head>
          <body>
            <div id="root" class="h-screen"></div>
          </body>
        </html>`);
  }

  /**
   * Generates the manifest.json file for the PWA application on the fly.
   * @param {import('express').Response} response
   * @param {number} code
   */
  async generateManifest(response) {
    let settings = { title: null, faviconURL: null };
    try {
      settings = await this.#savedSettings();
    } catch (error) {
      this.#log(`error generating manifest: ${error.message}`, error);
    }

    const name = settings.title ?? DEFAULT_TITLE;
    const customIcon = this.#validUrl(settings.faviconURL, null);
    response
      .type("application/json")
      .status(200)
      .send({
        name,
        short_name: name,
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        icons: customIcon
          ? [{ src: customIcon, sizes: "any" }]
          : DEFAULT_MANIFEST_ICONS,
      })
      .end();
  }
}

module.exports = { MetaGenerator, chosenTitle };
