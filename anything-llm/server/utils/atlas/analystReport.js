/**
 * Writes what the analyst found as a report in Markdown. The server does this,
 * so that it knows which workspaces the text of a report comes from.
 */
const list = (value) => (Array.isArray(value) ? value : []);

function frequencyReport(res, name) {
  const lines = [
    `# Most mentioned: ${name}`,
    `Sources read: ${res.docs_checked ?? 0}`,
    "",
  ];
  const items = list(res.items);
  if (items.length === 0) {
    lines.push(
      "_Nothing found for this category. Try another one, or use Read sources again._"
    );
    return lines;
  }
  lines.push("| Rank | Item | Clients | Docs | Mentions | Sources |");
  lines.push("|---:|---|---:|---:|---:|---|");
  items.forEach((it, idx) => {
    const sources = list(it.evidence)
      .slice(0, 3)
      .map((e) => (e.locator ? `${e.filename} (${e.locator})` : e.filename))
      .join("; ");
    lines.push(
      `| ${idx + 1} | ${it.label} | ${it.client_count ?? 0} | ${it.doc_count ?? 0} | ${it.mention_count ?? 0} | ${sources || "—"} |`
    );
  });
  return lines;
}

function tableReport(res, name) {
  const lines = [
    `# Full list: ${name}`,
    `Sources read: ${res.docs_checked ?? 0} · Not read: ${res.unread_docs ?? 0}`,
    "",
  ];
  const rows = list(res.rows);
  if (rows.length === 0) {
    lines.push("_No matching rows in the sources that were read._");
    return lines;
  }
  lines.push("| Item | Price | Seller | Source | Place in the source |");
  lines.push("|---|---|---|---|---|");
  for (const r of rows) {
    lines.push(
      `| ${r.label || "—"} | ${r.price || "—"} | ${r.seller || "—"} | ${r.filename || "—"} | ${r.locator || "—"} |`
    );
  }
  return lines;
}

function matchLine(m) {
  const evidence = list(m.evidence).filter((e) => e.filename);
  const where = evidence.length
    ? evidence
        .slice(0, 3)
        .map((e) => (e.locator ? `${e.filename} (${e.locator})` : e.filename))
    : list(m.matching_docs).slice(0, 3);
  return `- **${m.term}**${where.length ? `: ${where.join("; ")}` : ""}`;
}

function comparisonReport(res, name, targetName) {
  const matches = list(res.matches);
  const inBoth = matches.filter((m) => m.in_source !== false);
  const onlyElsewhere = matches.filter((m) => m.in_source === false);
  const gaps = list(res.gaps);
  const lines = [
    "# Compare",
    `${res.source_filename} in ${name}, compared with ${targetName || res.target_workspace}`,
    "",
    `## Found in both (${inBoth.length})`,
    ...(inBoth.length ? inBoth.map(matchLine) : ["- None."]),
  ];
  if (onlyElsewhere.length)
    lines.push(
      "",
      `## Only in the other sources (${onlyElsewhere.length})`,
      ...onlyElsewhere.map(matchLine)
    );
  // reportScope.js knows this heading by its first words. Lines with a place go above it.
  lines.push("", `## Not found in the other sources (${gaps.length})`);
  if (gaps.length === 0) lines.push("- None.");
  for (const g of gaps) {
    const own = g.in_source ? " (only in the chosen source)" : "";
    lines.push(`- ${typeof g === "string" ? g : g.term}${own}`);
  }
  return lines;
}

const BREAKDOWN_PARTS = [
  ["Steps", "step_by_step_chain", (x) => x.description],
  ["Techniques", "techniques", (x) => x.label],
  [
    "Offers",
    "offers",
    (x) => [x.service, x.price, x.seller].filter(Boolean).join(", "),
  ],
  ["Names", "entities", (x) => x.label],
  ["Web addresses", "domains_and_indicators", (x) => x.indicator],
  ["Failed controls", "control_failures", (x) => x.failure],
];

function breakdownReport(res, name) {
  const lines = [`# One source: ${res.filename || name}`];
  if (res.summary) lines.push("", res.summary);
  for (const [heading, key, textOf] of BREAKDOWN_PARTS) {
    const entries = list(res[key]);
    if (entries.length === 0) continue;
    lines.push("", `## ${heading}`);
    for (const entry of entries) {
      const text = textOf(entry) || entry.quote || "—";
      lines.push(`- ${text}${entry.locator ? ` (${entry.locator})` : ""}`);
    }
  }
  if (lines.length === 1) lines.push("", "_Nothing was found in this source._");
  return lines;
}

/**
 * @param {"frequency"|"extract"|"crossref"|"breakdown"} tool
 * @param {object} res - the answer of the analyst
 * @param {string} name - the workspace that is asked about
 * @param {string} [targetName] - the workspace it is compared with
 */
function analystReport(tool, res, name, targetName) {
  const build = {
    frequency: frequencyReport,
    extract: tableReport,
    crossref: comparisonReport,
    breakdown: breakdownReport,
  }[tool];
  return build(res, name, targetName).join("\n");
}

module.exports = { analystReport };
