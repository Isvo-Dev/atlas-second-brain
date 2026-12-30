const { PuppeteerWebBaseLoader } = require("./PuppeteerWebBaseLoader");
const { guardVisit, NOT_PUBLIC } = require("../publicVisit");
const { blocked } = require("../publicAddress");

/**
 * Puppeteer page loader for the collector. Always closes the browser, whether the
 * scrape succeeds or throws (navigation timeout, destroyed execution context,
 * net::ERR_*), so a long-running collector never accumulates orphaned Chromium
 * processes. Overrides scrape() because the base scrape() calls the static
 * _scrape by class name, which a subclass cannot intercept.
 * Also accepts `headers`, sent with every request of the page, and gives
 * `evaluate` the response of the page as a third argument, and as a fourth the
 * addresses that the page itself went through, by redirects or scripts.
 * The browser reaches the public internet only. A page that leads to this
 * computer or the local network fails with the code ADDRESS_BLOCKED.
 */
class PuppeteerLoader extends PuppeteerWebBaseLoader {
  async scrape() {
    const guard = await guardVisit();
    try {
      return await this.#visit(guard);
    } finally {
      guard?.close();
    }
  }

  async #visit(guard) {
    const { launch } = await PuppeteerWebBaseLoader.imports();
    const launchOptions = this.options?.launchOptions;
    const browser = await launch({
      headless: true,
      defaultViewport: null,
      ignoreDefaultArgs: ["--disable-extensions"],
      ...launchOptions,
      // The last one of two equal arguments counts.
      ...(guard && {
        args: [...(launchOptions?.args ?? []), ...guard.browserArgs],
      }),
    });
    const visited = [];
    const wentPrivate = () => visited.some((one) => guard?.refused(one));
    try {
      const page = await browser.newPage();
      page.on("request", (request) => {
        if (
          request.isNavigationRequest() &&
          request.frame() === page.mainFrame()
        )
          visited.push(request.url());
      });
      if (this.options?.headers)
        await page.setExtraHTTPHeaders(this.options.headers);
      const response = await page.goto(this.webPath, {
        timeout: 180000,
        waitUntil: "domcontentloaded",
        ...this.options?.gotoOptions,
      });
      const result = this.options?.evaluate
        ? await this.options.evaluate(page, browser, response, visited)
        : await page.evaluate(() => document.body.innerHTML);
      if (wentPrivate()) throw blocked(NOT_PUBLIC);
      return result;
    } catch (error) {
      throw wentPrivate() ? blocked(NOT_PUBLIC) : error;
    } finally {
      // A wedged browser can make close() reject; never leave its process behind.
      await browser.close().catch(() => browser.process()?.kill("SIGKILL"));
    }
  }
}

module.exports = { PuppeteerLoader };
