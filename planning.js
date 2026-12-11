import { ask, fits, promptLimit } from "./ai.js";

function resolutionPolicy(hasPR) {
  const rule = hasPR
    ? "This ticket has linked PRs. Only replace an individual conflicting clause when a comment AND an added PR diff line agree on the replacement. Quote the full added line without the +. Never infer agreement from missing evidence."
    : "This ticket has no linked PRs. Treat clear updates in comments as later requirements that supersede conflicting clauses in the description or acceptance criteria. Use the latest clear update for each clause. Do not require a PR or report a conflict solely because a comment changes the original. Ignore questions and speculation as overrides. Cite the exact original and comment, omitting link and added.";
  const citation = hasPR ? ',"link":"PR link","added":"code line"' : "";
  return (
    "Extract all testable requirements from description and acceptance criteria, one concise entry per distinct check. " +
    rule +
    ' Comments are ordered oldest to newest. Retain every unaffected clause. Put each replacement in requirements and cite the displaced clause in superseded. Quote exact substrings. Evidence may be excerpts. List genuinely unresolved conflicts, ambiguous or missing requirements in unresolved. Return {"requirements":["effective criterion"],"superseded":[{"original":"old clause","commentId":1,"quote":"comment excerpt"' +
    citation +
    '}],"unresolved":[]}'
  );
}
const extractInstruction =
  'Review this part of the evidence. Return {"quotes":[{"index":0,"text":"exact substring"}]}. Use the zero-based index in parts. Keep every distinct requirement and constraint in description or criteria and all comments clarifying or contradicting behavior. For diffs keep the most relevant complete added lines supporting or contradicting behavior, including the leading +. Ignore formatting, boilerplate and unrelated code. Never paraphrase or use ellipses. Use an empty array only for irrelevant content. Do not resolve conflicts here.';

const size = (value) => Buffer.byteLength(JSON.stringify(value));

// Split at line boundaries where possible. Count JSON escapes and UTF-8 bytes
// to keep each evidence batch within the request limit.
function* pieces(text, budget) {
  if (budget < 16)
    throw Error("Evidence source identifier exceeds the batch size");
  while (text.length > budget || size(text) > budget) {
    let lo = 1,
      hi = Math.min(text.length, budget);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (size(text.slice(0, mid)) <= budget) lo = mid;
      else hi = mid - 1;
    }
    const boundary =
      Math.max(text.lastIndexOf("\n", lo - 1), text.lastIndexOf(" ", lo - 1)) +
      1;
    let end = boundary > lo / 2 ? boundary : lo;
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    yield text.slice(0, end);
    text = text.slice(end);
  }
  if (text) yield text;
}

async function batches(jobs, fn) {
  const out = [];
  for (let i = 0; i < jobs.length; i += 2) {
    out.push(
      ...(await Promise.all(
        jobs.slice(i, i + 2).map((job, j) => fn(job, i + j)),
      )),
    );
  }
  return out;
}

export async function resolveTicket(
  provider,
  ticket,
  progress = () => {},
  request = ask,
) {
  const resolveInstruction = resolutionPolicy(ticket.prs.length > 0);
  if (fits(provider, resolveInstruction, ticket))
    return request(provider, resolveInstruction, ticket);
  const limit = promptLimit(provider);
  // Preserve whole fields in priority order. Only oversized evidence needs
  // extraction. Original sources remain untouched for final validation.
  const core = { title: ticket.title };
  const pending = [];
  for (const field of ["criteria", "description", "comments", "prs"]) {
    if (size({ ...core, [field]: ticket[field] }) <= limit * 0.32) {
      core[field] = ticket[field];
      continue;
    }
    if (field === "prs")
      for (const { link, diff } of ticket.prs)
        pending.push({ field, link, text: diff });
    else if (field === "comments")
      for (const { id, text, createdDate } of ticket.comments)
        pending.push({ field, id, text, createdDate });
    else pending.push({ field, text: ticket[field] });
  }
  const budget = limit - size(core) - size(extractInstruction) - 1600;
  if (budget < 1024)
    throw Error("Ticket title leaves insufficient room for evidence");
  const jobs = [];
  let parts = [],
    used = 0;
  for (const { text, ...meta } of pending) {
    for (const part of pieces(text, budget - size(meta) - 64)) {
      const entry = { ...meta, text: part };
      const bytes = size(entry) + 1;
      if (used + bytes > budget) {
        jobs.push(parts);
        parts = [];
        used = 0;
      }
      parts.push(entry);
      used += bytes;
    }
  }
  if (parts.length) jobs.push(parts);
  const excerpts = await batches(jobs, async (parts, i) => {
    progress("Evidence " + (i + 1) + "/" + jobs.length);
    const result = await request(provider, extractInstruction, {
      context: core,
      parts,
    });
    if (!Array.isArray(result.quotes))
      throw Error("Missing evidence review for batch " + (i + 1));
    result.quotes.sort((a, b) => a.index - b.index);
    return result.quotes.map(({ index, text }) => {
      const original = parts[index];
      if (
        !Number.isInteger(index) ||
        !original ||
        typeof text !== "string" ||
        !text.trim() ||
        !original.text.includes(text)
      )
        throw Error("Unverifiable evidence excerpt in batch " + (i + 1));
      return { ...original, text };
    });
  });
  const unique = new Map(excerpts.flat().map((e) => [JSON.stringify(e), e]));
  const evidence = { ...core, excerpts: [...unique.values()] };
  for (const field of ["criteria", "description"]) {
    if (
      ticket[field].trim() &&
      !core[field] &&
      !evidence.excerpts.some((e) => e.field === field)
    )
      throw Error("No verifiable excerpts for " + field);
  }
  progress("Requirements");
  if (!fits(provider, resolveInstruction, evidence))
    throw Error(
      "Selected evidence still needs " +
        size(evidence) +
        " bytes after " +
        jobs.length +
        " batches. Cannot safely resolve all conflicts within " +
        limit +
        " bytes.",
    );
  return request(provider, resolveInstruction, evidence);
}

const schema =
  'Each step is {op:"click|fill|select|check|visible|hidden|equals",by:"role|text|label|placeholder|testId",role:"button",name:"exact accessible name",value:"fill text, option label or expected full text"}. Use only one listed value per key. visible, hidden and equals are assertions.';
const exploreInstruction =
  'Explore the current app to locate relevant UI. Return {"steps":[]} when enough is known to write tests, or up to 4 non-assertion steps to reach the next state. If blocked return {"blocked":"reason"}. Use only safe test data. ' +
  schema;
const testInstruction =
  'Write independent tests from observed UI, each starting on the initial page. Cover every requirement in this batch using its zero-based index within this batch. Combine related checks where appropriate. Assert the required behavior even if the app differs. End each test with an assertion. Return {"cases":[{"title":"...","covers":[0],"steps":[]}]} or {"blocked":"reason"} if impossible. ' +
  schema;

function browserContext(provider, instruction, requirements, history) {
  const context = { requirements, history: history.map((h) => ({ ...h })) };
  // Keep every action and prioritize the current page over older snapshots.
  for (const entry of context.history) {
    if (fits(provider, instruction, context)) return context;
    const excess =
      size(context) + size(instruction) + 512 - promptLimit(provider);
    entry.snapshot =
      entry.snapshot.slice(0, Math.max(0, entry.snapshot.length - excess)) +
      "…";
  }
  if (!fits(provider, instruction, context))
    throw Error(
      "Requirements and action history exceed the browser context budget",
    );
  return context;
}

export function nextActions(provider, requirements, history) {
  return ask(
    provider,
    exploreInstruction,
    browserContext(provider, exploreInstruction, requirements, history),
  );
}

export async function writeCases(
  provider,
  requirements,
  history,
  progress = () => {},
  request = ask,
) {
  const groups = [];
  const batchSize = 5;
  for (let i = 0; i < requirements.length; i += batchSize)
    groups.push(requirements.slice(i, i + batchSize));
  const results = await batches(groups, async (group, i) => {
    progress("Codify " + (i + 1) + "/" + groups.length);
    const result = await request(
      provider,
      testInstruction,
      browserContext(provider, testInstruction, group, history),
    );
    if (result.blocked) throw Error(String(result.blocked));
    if (!Array.isArray(result.cases))
      throw Error("Missing cases in batch " + (i + 1));
    return result.cases.map((c) => {
      if (
        !Array.isArray(c.covers) ||
        !c.covers.every(
          (n) => Number.isInteger(n) && n >= 0 && n < group.length,
        )
      )
        throw Error("Invalid requirement reference in batch " + (i + 1));
      const covers = c.covers.map((n) => n + i * batchSize);
      const title =
        groups.length > 1 && typeof c.title === "string" && c.title.trim()
          ? "[Req " + covers.map((n) => n + 1).join(", ") + "] " + c.title
          : c.title;
      return { ...c, title, covers };
    });
  });
  return results.flat();
}
