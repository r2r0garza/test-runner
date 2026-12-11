import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { cleanText, normalizeTicket, reviewTicket } from "../evidence.js";
import { validateResolution, cliFailure } from "../ai.js";
import { resolveTicket } from "../planning.js";
import { fixture, samples } from "../demo.js";

test("ADO HTML preserves paragraphs, nested lists, entities, tables and preformatted code", () => {
  const result = cleanText(
    '<h2>Order status</h2><div>Paid&nbsp;&amp; shipped<br>For totals &lt; $20</div><ol><li>Check <b>cart</b></li><li>Open detail<ul><li>Verify tax</li></ul></li></ol><table><tr><th>Total</th><th>Tax</th></tr><tr><td>20</td><td>3</td></tr></table><pre>a\n  b</pre><img src="data:image/png;base64,abc" alt="Example"><script>alert(123)</script><style>html {color:red}</style>',
  );
  assert.match(result, /Order status\n+Paid & shipped\nFor totals < \$20/);
  assert.match(result, /1\. Check cart\n +2\. Open detail\n +- Verify tax/);
  assert.match(result, /Total +Tax\n20 +3/);
  assert.match(result, /a\n  b/);
  assert.match(result, /\[Image: Example\]/);
  assert.doesNotMatch(result, /alert|base64|color:red|<div>/);
  assert.equal(cleanText("1 < 2\r\nshow <customer>"), "1 < 2\nshow <customer>");
});
test("review JSON uses line arrays, raw data stays intact, quotes match across markup", () => {
  const { ticket, plan } = fixture(samples[0]);
  ticket.description = "<div>Start</div><div>Open details</div>";
  ticket.criteria = "<p>Standard <b>shipping</b></p>";
  ticket.comments[0].text =
    "<div>Note</div><div>Change the label to <span>Free shipping</span></div>";
  ticket.prs[0].diff += "\n+<div>do not remove this HTML</div>";
  const original = structuredClone(ticket);
  const clean = normalizeTicket(ticket);
  const file = reviewTicket(clean);
  assert.deepEqual(file.description, ["Start", "Open details"]);
  assert.deepEqual(file.criteria, ["Standard shipping"]);
  assert.deepEqual(file.comments[0].text, [
    "Note",
    "Change the label to Free shipping",
  ]);
  assert.equal(file.prs[0].diff.join("\n"), original.prs[0].diff);
  assert.deepEqual(ticket, original);
  assert.equal(validateResolution(clean, plan), plan);
});
test("Copilot receives actual line breaks and clean ACs even with large inline ADO styles", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "testlane-prompt-"));
  const windows = process.platform === "win32";
  const command = join(dir, windows ? "mock.cjs" : "copilot");
  const shim = join(dir, "copilot.cmd");
  if (windows)
    writeFileSync(
      shim,
      '@echo off\r\n"' + process.execPath + '" "%~dp0mock.cjs" %*\r\n',
    );
  const log = join(dir, "input.txt");
  const old = process.env.PATH;
  t.after(() => {
    process.env.PATH = old;
    if (windows) unlinkSync(shim);
    unlinkSync(command);
    unlinkSync(log);
    rmdirSync(dir);
  });
  writeFileSync(
    command,
    '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(' +
      JSON.stringify(log) +
      ',JSON.stringify({args:process.argv.slice(2),prompt:require("node:fs").readFileSync(0,"utf8")})); console.log("{}")',
    { mode: 0o700 },
  );
  process.env.PATH = dir + delimiter + old;
  const { ticket } = fixture(samples[0]);
  ticket.description = "<div>Open details<br>Read total</div>";
  ticket.criteria =
    "<ol>" +
    Array.from(
      { length: 20 },
      (_, n) =>
        '<li style="' +
        "color:red;".repeat(600) +
        '">Check ' +
        (n + 1) +
        "</li>",
    ).join("") +
    "</ol>";
  ticket.comments[0].text = "<div>First</div><div>Second</div>";
  assert.ok(ticket.criteria.length > 108000);
  await resolveTicket({ type: "copilot" }, normalizeTicket(ticket));
  const { prompt, args } = JSON.parse(readFileSync(log, "utf8"));
  assert.deepEqual(args, [
    "--silent",
    "--no-ask-user",
    "--available-tools=",
    "--disable-builtin-mcps",
    "--no-custom-instructions",
  ]);
  assert.match(prompt, /Description:\nOpen details\nRead total/);
  assert.match(prompt, /19\. Check 19\n *20\. Check 20/);
  assert.match(prompt, /Comment ID 3:\nFirst\nSecond/);
  assert.doesNotMatch(prompt, /color:red|<li|<div|\\n/);
  assert.ok(prompt.length < 2500);

  const longDiff =
    "diff --git a/cart b/cart\n" + "+shipping 🛒\n".repeat(7000) + "+last line";
  ticket.prs[0].diff = longDiff;
  await resolveTicket(
    { type: "copilot", model: "test-model" },
    normalizeTicket(ticket),
  );
  const large = JSON.parse(readFileSync(log, "utf8"));
  assert.deepEqual(large.args, ["--model", "test-model", ...args]);
  assert.ok(Buffer.byteLength(large.prompt) > 100000);
  assert.ok(large.prompt.endsWith(longDiff));
});

test("CLI errors distinguish invalid arguments from authentication without exposing provider text", () => {
  for (const [stderr, match] of [
    [
      "Invalid --deny-tool value. Error: Invalid rule format: *",
      /launch option/,
    ],
    ["Error: No authentication information found.", /valid credentials/],
    ["Something else", /check-copilot/],
  ]) {
    const message = cliFailure("copilot", {
      code: 1,
      stderr: stderr + " private-ticket",
    });
    assert.match(message, match);
    assert.doesNotMatch(message, /private-ticket/);
  }
});
