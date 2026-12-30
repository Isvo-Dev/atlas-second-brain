const { v4 } = require("uuid");
const { PuppeteerLoader } = require("../../utils/puppeteer");
const { writeToServerDocuments } = require("../../utils/files");
const { tokenizeString } = require("../../utils/tokenizer");
const { default: slugify } = require("slugify");
const {
  returnResult,
  determineContentType,
  processAsFile,
  parseContentType,
  startsLikePdf,
  FIRST_ANSWER_MS,
} = require("../helpers");
const {
  loadYouTubeTranscript,
} = require("../../utils/extensions/YoutubeTranscript");
const RuntimeSettings = require("../../utils/runtimeSettings");
const { htmlToMarkdown } = require("../helpers/htmlToMarkdown");
const { decodePathname } = require("../../utils/url");
const { pageMetadata } = require("../../utils/pageMetadata");
const { readPostLink, postAsText, postTitle } = require("./postLink");
const { readableAddress } = require("../../utils/readableAddress");
const { shownAddress } = require("../../utils/shownAddress");
const { visitFetch, NOT_PUBLIC } = require("../../utils/publicVisit");
const { asksForHuman } = require("../../utils/humanCheck");

/** Fewer letters than this is a loading or checking screen, not a page. */
const MIN_LETTERS = 20;

/** What the site answered instead of the page, or null when it is the page. */
function whyErrorPage(status) {
  if (status === 404 || status === 410)
    return `The page was not found at this address (error ${status}).`;
  if (status === 401 || status === 403)
    return `The site does not let Atlas read this page (error ${status}).`;
  if (status >= 400)
    return `The site could not show this page (error ${status}).`;
  return null;
}

/**
 * Why a page must not be saved as a source, or null when it can be.
 * @param {{content: string, html: string, addresses: string[], status: number}} page
 */
function whyNotSaved({ content, html, addresses, status }) {
  if (asksForHuman({ content, html, addresses, status }))
    return "The site first wants proof that a human is visiting, so it did not let Atlas read this page. Nothing was saved.";
  const problem = whyErrorPage(status);
  if (problem) return problem;
  // The address of a link or picture is no text.
  const letters = content.replace(/\]\([^)]*\)/g, "]").match(/\p{L}/gu) ?? [];
  if (letters.length < MIN_LETTERS)
    return "This page has almost no text, so there is nothing to save.";
  return null;
}

/**
 * Scrape a generic URL and return the content in the specified format
 * @param {Object} config - The configuration object
 * @param {string} config.link - The URL to scrape
 * @param {('html' | 'text')} config.captureAs - The format to capture the page content as. Default is 'text'
 * @param {{[key: string]: string}} config.scraperHeaders - Custom headers to use when making the request
 * @param {{[key: string]: string}} config.metadata - Metadata to use when creating the document
 * @param {Object} config.options - The collector options sent by the server, used when the link is a file
 * @param {boolean} config.saveAsDocument - Whether to save the content as a document. Default is true
 * @returns {Promise<Object>} - The content of the page
 */
async function scrapeGenericUrl({
  link,
  captureAs = "text",
  scraperHeaders = {},
  metadata = {},
  options = {},
  saveAsDocument = true,
}) {
  // Before anything is asked: some sites do not allow programs to read posts.
  const found = await readPostLink(link);
  if (found?.refusal) {
    console.error(`Not read: ${found.refusal}`);
    return returnResult({
      success: false,
      reason: found.refusal,
      documents: [],
      content: null,
      saveAsDocument,
    });
  }
  if (found) return savePost(found.post, saveAsDocument);

  // Only the site itself gets the address with its key.
  const { address } = shownAddress(link);
  /** @type {'web' | 'file' | 'youtube'} */
  console.log(`-- Working URL ${address} => (captureAs: ${captureAs}) --`);
  let { contentType, processVia } = await determineContentType(link);
  console.log(`-- URL determined to be ${contentType} (${processVia}) --`);

  /**
   * When the content is a file or a YouTube video, we can use the existing processing functions
   * These are self-contained and will return the correct response based on the saveAsDocument flag already
   * so we can return the content immediately.
   */
  const readAsFile = (type) =>
    processAsFile({
      uri: link,
      saveAsDocument,
      metadata,
      options,
      contentType: type,
    });
  if (processVia === "file") return await readAsFile(contentType);
  else if (processVia === "youtube")
    return await loadYouTubeTranscript(
      { url: link, metadata },
      { parseOnly: saveAsDocument === false }
    );

  // Otherwise, assume the content is a webpage and scrape the content from the webpage
  const { content, html, addresses, status, isPdf, reason } =
    await getPageContent({
      link,
      captureAs,
      headers: scraperHeaders,
    });
  if (isPdf) return await readAsFile("application/pdf");
  if (!content || !content.length) {
    console.error(`Resulting URL content was empty at ${address}.`);
    return returnResult({
      success: false,
      reason: reason ?? `No URL content found at ${address}.`,
      documents: [],
      content: null,
      saveAsDocument,
    });
  }

  // If the captureAs is text, return the content as a string immediately
  // so that we dont save the content as a document
  if (!saveAsDocument)
    return returnResult({
      success: true,
      content,
      saveAsDocument,
    });

  const problem = whyNotSaved({ content, html, addresses, status });
  if (problem) {
    console.error(`Not saved: ${address}. ${problem}`);
    return returnResult({ success: false, reason: problem, documents: [] });
  }

  // Save the content as a document from the URL
  const url = new URL(address);
  const decodedPathname = decodePathname(url.pathname);
  const filename = `${url.hostname}${decodedPathname.replace(/\//g, "_")}`;
  const { title, published, docAuthor } = pageMetadata(html, address);
  const data = {
    id: v4(),
    // Title, date and url together tell sources apart, so pages that differ only by query need their own url.
    url:
      "file://" +
      slugify(filename + url.search.replace(/[?&=]/g, "_")) +
      ".html",
    title: metadata.title || title || readableAddress(address),
    docAuthor: metadata.docAuthor || docAuthor,
    description: metadata.description || "No description found.",
    docSource: metadata.docSource || "URL link uploaded by the user.",
    chunkSource: `link://${address}`,
    published,
    wordCount: content.split(" ").length,
    pageContent: content,
    token_count_estimate: tokenizeString(content),
  };

  const document = writeToServerDocuments({
    data,
    filename: `url-${slugify(filename)}-${data.id}`,
  });
  console.log(`[SUCCESS]: URL ${address} converted & ready for embedding.\n`);
  return {
    success: true,
    reason: null,
    documents: [document],
    fetchedFrom: addresses,
  };
}

/**
 * Saves a post from X as one source
 * @param {Object} post - What `readPostLink` found
 * @param {boolean} saveAsDocument - Whether to save it, or only return its text
 */
function savePost(post, saveAsDocument) {
  const content = postAsText(post);
  if (!saveAsDocument)
    return returnResult({ success: true, content, saveAsDocument });

  const name = `x.com_${post.address.split("/").slice(3).join("_")}`;
  const id = v4();
  const document = writeToServerDocuments({
    data: {
      id,
      url: `file://${name}.html`,
      title: postTitle(post),
      docAuthor: `${post.name} (@${post.handle})`,
      // The reader shows this field, because there is no original file.
      description: content,
      docSource: "Post on X, added by its link.",
      chunkSource: `link://${post.address}`,
      published: post.published ?? "unknown",
      wordCount: content.split(/\s+/).length,
      pageContent: content,
      token_count_estimate: tokenizeString(content),
    },
    filename: `url-${name}-${id}`,
  });
  return {
    success: true,
    reason: null,
    documents: [document],
    fetchedFrom: [post.address],
  };
}

/**
 * Validate the headers object
 * - Keys & Values must be strings and not empty
 * - Assemble a new object with only the valid keys and values
 * @param {{[key: string]: string}} headers - The headers object to validate
 * @returns {{[key: string]: string}} - The validated headers object
 */
function validatedHeaders(headers = {}) {
  try {
    if (Object.keys(headers).length === 0) return {};
    let validHeaders = {};
    for (const key of Object.keys(headers)) {
      if (!key?.trim()) continue;
      if (typeof headers[key] !== "string" || !headers[key]?.trim()) continue;
      validHeaders[key] = headers[key].trim();
    }
    return validHeaders;
  } catch (error) {
    console.error("Error validating headers", error);
    return {};
  }
}

/**
 * Get the content of a page
 * @param {Object} config - The configuration object
 * @param {string} config.link - The URL to get the content of
 * @param {('html' | 'text')} config.captureAs - The format to capture the page content as. Default is 'text'
 * @param {{[key: string]: string}} config.headers - Custom headers to use when making the request
 * @returns {Promise<{content: string|null, html: string, addresses: string[], status?: number, isPdf?: boolean, reason?: string}>} - The content of the page, the HTML it was made from, every known address on the way to it, the last one being its own, the status the site answered with, and why there is no content when a person should know
 */
async function getPageContent({ link, captureAs = "text", headers = {} }) {
  try {
    let pageContents = [];
    let html = "";
    let addresses = [];
    let status;
    const runtimeSettings = new RuntimeSettings();

    /** @type {import('puppeteer').PuppeteerLaunchOptions} */
    let launchConfig = { headless: "new" };

    /* On MacOS 15.1, the headless=new option causes the browser to crash immediately.
     * It is not clear why this is the case, but it is reproducible. Since AnythinglLM
     * in production runs in a container, we can disable headless mode to workaround the issue for development purposes.
     *
     * This may show a popup window when scraping a page in development mode.
     * This is expected behavior if seen in development mode on MacOS 15+
     */
    if (
      process.platform === "darwin" &&
      process.env.NODE_ENV === "development"
    ) {
      console.log(
        "Darwin Development Mode: Disabling headless mode to prevent Chromium from crashing."
      );
      launchConfig.headless = "false";
    }

    const loader = new PuppeteerLoader(link, {
      launchOptions: {
        headless: launchConfig.headless,
        ignoreHTTPSErrors: true,
        args: runtimeSettings.get("browserLaunchArgs"),
      },
      gotoOptions: {
        waitUntil: "networkidle2",
      },
      headers: validatedHeaders(headers),
      async evaluate(page, _browser, response, visited = []) {
        const redirects = response?.request().redirectChain() ?? [];
        addresses = [link, ...redirects.map((request) => request.url())];
        if (response) addresses.push(response.url());
        status = response?.status?.();
        html = await page.evaluate(() => document.documentElement.innerHTML);
        // Read after the page, which can have moved on by itself.
        addresses.push(...visited, page.url());
        if (!/^https?:/.test(page.url()))
          throw new Error("The browser could not open where the page leads.");
        if (captureAs === "html") return html;
        // Links on the page itself would take the key into the text.
        return htmlToMarkdown(html, shownAddress(page.url())?.address);
      },
    });

    const docs = await loader.load();
    for (const doc of docs) pageContents.push(doc.pageContent);
    return { content: pageContents.join(" "), html, addresses, status };
  } catch (error) {
    if (error.code === "ADDRESS_BLOCKED")
      return { content: null, html: "", addresses: [], reason: NOT_PUBLIC };
    console.error(
      "getPageContent failed to be fetched by puppeteer - falling back to fetch!",
      error
    );
  }

  const abortController = new AbortController();
  const timeout = setTimeout(
    () => abortController.abort(new Error("The page took too long.")),
    2 * FIRST_ANSWER_MS
  );
  try {
    const response = await visitFetch(link, {
      method: "GET",
      signal: abortController.signal,
      headers: {
        "Content-Type": "text/plain",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/85.0.4183.83 Safari/537.36,gzip(gfe)",
        ...validatedHeaders(headers),
      },
    });
    // A file is no page. Its bytes as text would look like a good source.
    const type = parseContentType(response.headers.get("Content-Type"));
    const isText = !type || /^text\/|[/+](xml|json)$/.test(type);
    const bytes = isText ? Buffer.from(await response.arrayBuffer()) : null;
    if (
      response.ok &&
      (type === "application/pdf" || startsLikePdf(bytes ?? []))
    )
      return { content: null, html: "", addresses: [], isPdf: true };
    if (!isText || bytes.includes(0))
      return {
        content: null,
        html: "",
        addresses: [],
        reason: "This link leads to a file that Atlas cannot read.",
      };
    const pageText = bytes.toString("utf8");
    const content =
      captureAs === "html"
        ? pageText
        : await htmlToMarkdown(pageText, shownAddress(response.url)?.address);
    return {
      content,
      html: pageText,
      addresses: [link, response.url],
      status: response.status,
    };
  } catch (error) {
    if (error.code === "ADDRESS_BLOCKED")
      return { content: null, html: "", addresses: [], reason: NOT_PUBLIC };
    console.error("getPageContent failed to be fetched by any method.", error);
    if (abortController.signal.aborted)
      return {
        content: null,
        html: "",
        addresses: [],
        reason: abortController.signal.reason.message,
      };
  } finally {
    clearTimeout(timeout);
  }

  return { content: null, html: "", addresses: [] };
}

module.exports = {
  scrapeGenericUrl,
  whyErrorPage,
};
