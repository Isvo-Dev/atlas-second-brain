const { safeJsonParse } = require("../../http");
const { askBeforeSending } = require("../../atlas/webAccess");
const { shown } = require("../../atlas/waysOut");

/** Headers that hold a key. */
const KEY_NAMES = /auth|key|token|secret|cookie|password/i;

/**
 * Execute an API call flow step
 * @param {Object} config Flow step configuration
 * @param {Object} context Execution context with introspect function
 * @returns {Promise<string>} Response data
 */
async function executeApiCall(config, context) {
  const { url, method, headers = [], body, bodyType, formData } = config;
  const {
    introspect,
    logger,
    aibitat,
    redact = (text) => text,
    isFixed = () => false,
  } = context;
  logger(`\x1b[43m[AgentFlowToolExecutor]\x1b[0m - executing API Call block`);
  introspect(`Making ${method} request to external API...`);

  const requestConfig = {
    method,
    headers: headers.reduce((acc, h) => {
      const name = String(h?.key ?? "").trim();
      if (name) acc[name] = h.value;
      return acc;
    }, {}),
  };

  if (["POST", "PUT", "PATCH"].includes(method)) {
    const hasContentType = Object.keys(requestConfig.headers).some(
      (name) => name.toLowerCase() === "content-type"
    );
    if (bodyType === "form") {
      const formDataObj = new URLSearchParams();
      formData.forEach(({ key, value }) => formDataObj.append(key, value));
      requestConfig.body = formDataObj.toString();
      if (!hasContentType)
        requestConfig.headers["Content-Type"] =
          "application/x-www-form-urlencoded";
    } else if (bodyType === "json") {
      const parsedBody = safeJsonParse(body, null);
      if (parsedBody !== null) {
        requestConfig.body = JSON.stringify(parsedBody);
      } else if (body?.trim()) {
        throw new Error(
          "The request body of this API Call block is not valid JSON. Open the flow in the Agent Builder and check the body for syntax errors such as missing commas, brackets, or quotes."
        );
      }
      if (!hasContentType)
        requestConfig.headers["Content-Type"] = "application/json";
    } else if (bodyType === "text") {
      requestConfig.body = String(body);
    } else {
      requestConfig.body = body;
    }
  }

  const { origin, host } = new URL(url);
  const refused = await askBeforeSending(aibitat, {
    skillName: "agent-flow",
    description: `A flow wants to send this to ${host}:`,
    payload: {
      receiver: origin,
      words: redact(
        shown({
          address: `${method} ${url}`,
          ...(Object.keys(requestConfig.headers).length && {
            headers: Object.fromEntries(
              Object.entries(requestConfig.headers).map(([name, value]) => [
                name,
                KEY_NAMES.test(name) && isFixed(name) ? "[redacted]" : value,
              ])
            ),
          }),
          ...(requestConfig.body && { text: requestConfig.body }),
        })
      ),
    },
  });
  if (refused) throw new Error(refused);

  try {
    introspect(`Sending body to ${url}: ${requestConfig?.body || "No body"}`);
    // The question named one receiver, so nothing is sent on to another.
    const response = await fetch(url, { ...requestConfig, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      // The model reads this. The whole address can repeat a key of the flow.
      const next = response.headers.get("location");
      const place =
        next && URL.canParse(next, url) ? new URL(next, url).origin : "unknown";
      throw new Error(
        `${redact(host)} asked to send this on to another address at ${redact(place)}, so Atlas stopped. Put that address into the flow if you trust it.`
      );
    }
    if (!response.ok) {
      introspect(`Request failed with status ${response.status}`);
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    introspect(`API call completed`);
    const responseText = await response.text();
    try {
      // JSON bodies parse into values; anything else (plain text, HTML,
      // empty bodies) is passed through verbatim. We intentionally avoid
      // safeJsonParse here so non-JSON bodies are never "repaired" into
      // invented JSON or reduced to an embedded JSON substring.
      return JSON.parse(responseText);
    } catch {
      return responseText;
    }
  } catch (error) {
    console.error(error);
    throw new Error(`API Call failed: ${error.message}`);
  }
}

module.exports = executeApiCall;
