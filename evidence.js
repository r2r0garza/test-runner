import { compile } from "html-to-text";

const renderHTML = compile({
  wordwrap: false,
  preserveNewlines: true,
  limits: { maxInputLength: Infinity },
  formatters: {
    imageLabel(element, walk, builder) {
      const alt = element.attribs.alt?.trim();
      builder.addInline(alt ? "[Image: " + alt + "]" : "[Image]");
    },
  },
  selectors: [
    ...["script", "style", "template", "noscript", "svg"].map((selector) => ({
      selector,
      format: "skip",
    })),
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({
      selector,
      options: { uppercase: false },
    })),
    { selector: "img", format: "imageLabel" },
    {
      selector: "a",
      options: {
        hideLinkHrefIfSameAsText: true,
        pathRewrite: (href) =>
          /^(?:data|javascript):/i.test(href.trim()) ? "" : href,
      },
    },
    { selector: "ul", options: { itemPrefix: "- " } },
    {
      selector: "table",
      format: "dataTable",
      options: { uppercaseHeaderCells: false, maxColumnWidth: 10000 },
    },
  ],
});

// Avoid treating plain-text comparisons, placeholders and Markdown as HTML.
const markup =
  /<\/?(?:html|body|div|p|br|hr|span|a|strong|b|i|em|u|s|del|ins|font|img|ol|ul|li|table|tr|th|td|pre|code|h[1-6]|blockquote|section|style|script|svg|template)(?=[\s/>])|&(?:#\d+|#x[\da-f]+|[a-z]+);/i;
export function cleanText(value) {
  const input = (value ?? "").replace(/\r\n?/g, "\n");
  if (!markup.test(input)) return input;
  return renderHTML(input)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeTicket(raw) {
  return {
    ...raw,
    description: cleanText(raw.description),
    criteria: cleanText(raw.criteria),
    comments: raw.comments.map((c) => ({ ...c, text: cleanText(c.text) })),
  };
}

// A JSON string always escapes newlines. Use line arrays for the review file
// while retaining strings internally for exact quote checks and chunking.
export function reviewTicket(ticket) {
  return {
    ...ticket,
    description: ticket.description.split("\n"),
    criteria: ticket.criteria.split("\n"),
    comments: ticket.comments.map((c) => ({ ...c, text: c.text.split("\n") })),
    prs: ticket.prs.map((p) => ({ ...p, diff: p.diff.split("\n") })),
  };
}

// Keep real line breaks in the CLI argument and API message. Source labels
// include the identifiers needed for verification against the normalized ticket.
export function formatEvidence(data) {
  const core = data.context ?? data;
  const lines = ["Title: " + core.title];
  if (core.description) lines.push("Description:\n" + core.description);
  if (core.criteria) lines.push("Acceptance criteria:\n" + core.criteria);
  for (const c of core.comments ?? [])
    lines.push(
      "Comment ID " +
        c.id +
        (c.createdDate ? " (" + c.createdDate + ")" : "") +
        ":\n" +
        c.text,
    );
  for (const p of core.prs ?? []) lines.push("PR " + p.link + ":\n" + p.diff);
  for (const [index, part] of (data.parts ?? data.excerpts ?? []).entries()) {
    const source =
      part.field === "comments"
        ? "comment ID " +
          part.id +
          (part.createdDate ? " (" + part.createdDate + ")" : "")
        : part.field === "prs"
          ? "PR " + part.link
          : part.field;
    lines.push(
      (data.parts ? "parts[" + index + "] " : "Excerpt ") +
        source +
        ":\n" +
        part.text,
    );
  }
  return lines.join("\n\n");
}
