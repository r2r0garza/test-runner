import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { ask, validateResolution } from "./ai.js";
import { action, assertion, guard, perform } from "./actions.js";
import { readTicket } from "./sources.js";
import { fixture } from "./demo.js";

const update = (patch) => process.send(patch);
const json = JSON.stringify;
const write = (file, data) =>
  fs.writeFileSync(file, typeof data === "string" ? data : json(data, null, 2));
const schema =
  'Each step is {op:"click|fill|select|check|visible|hidden|equals",by:"role|text|label|placeholder|testId",role:"button",name:"exact accessible name",value:"fill text, option label or expected full text"}. Use only one listed value per key. visible, hidden and equals are assertions.';
async function explore(provider, options, plan, item, demo) {
  const browser = await chromium.launch();
  const history = [];
  try {
    const { origins, ...contextOptions } = options;
    const context = await browser.newContext(contextOptions);
    await guard(context, options.baseURL, origins);
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(options.baseURL, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(350);
      const snapshot = (await page.locator("body").ariaSnapshot()).slice(
        0,
        10000,
      );
      history.push({ snapshot });
      write("exploration.json", history);
      const next = demo
        ? {
            steps: i
              ? []
              : [
                  {
                    op: "click",
                    by: "role",
                    role: "button",
                    name: "Show details",
                  },
                ],
          }
        : await ask(
            provider,
            'Explore the current app to locate relevant UI. Return {"steps":[]} when enough is known to write tests, or up to 4 non-assertion steps to reach the next state. If blocked return {"blocked":"reason"}. Use only safe test data. ' +
              schema,
            { requirements: plan.requirements, history },
          );
      if (next.blocked) throw Error(String(next.blocked));
      if (!next.steps.length) {
        if (demo)
          return [
            {
              title: item.title,
              covers: [0],
              steps: [
                ...history[0].steps,
                { op: "visible", by: "text", name: item.expected },
              ],
            },
          ];
        const result = await ask(
          provider,
          'Write independent tests from observed UI, each starting on the initial page. Cover every requirement using its zero-based index. Assert the required behavior even if the app differs. End each test with an assertion. Return {"cases":[{"title":"...","covers":[0],"steps":[]}]} or {"blocked":"reason"} if impossible. ' +
            schema,
          { requirements: plan.requirements, history },
        );
        if (result.blocked) throw Error(String(result.blocked));
        return result.cases;
      }
      if (!Array.isArray(next.steps) || next.steps.length > 4)
        throw Error("Invalid exploration batch");
      history.at(-1).steps = next.steps;
      for (const s of next.steps) {
        if (assertion(action(s)))
          throw Error("Unexpected assertion during exploration");
        await perform(page, s);
      }
    }
    throw Error("Exploration reached its eight-round budget");
  } finally {
    await browser.close();
  }
}
async function run({ item, app, provider, dir, demo }) {
  const session = path.resolve(
    ".local/sessions/" + app.id + "-" + item.env + ".json",
  );
  const cli = path.resolve("node_modules/@playwright/test/cli.js");
  fs.copyFileSync("actions.js", dir + "/actions.js");
  process.chdir(dir);
  update({ stage: "Evidence" });
  const sample = demo ? fixture(item) : null;
  const ticket = sample?.ticket ?? (await readTicket(app, item));
  write("ticket.json", ticket);
  update({ stage: "Requirements" });
  const plan =
    sample?.plan ??
    (await ask(
      provider,
      'Extract all testable requirements from description and acceptance criteria. Only replace an individual conflicting clause when a comment AND an added PR diff line agree on the replacement. Retain every unaffected clause. Quote exact substrings and the full added line without the +. List unsupported conflicts, ambiguous or missing requirements in unresolved. Return {"requirements":["effective criterion"],"superseded":[{"original":"old clause","commentId":1,"quote":"comment excerpt","link":"PR link","added":"code line"}],"unresolved":[]}',
      ticket,
    ));
  write("requirements.json", plan);
  validateResolution(ticket, plan);
  update({
    stage: "Explore",
    requirements: plan.requirements,
    superseded: plan.superseded,
  });
  const options = {
    baseURL: app[item.env],
    serviceWorkers: "block",
    origins: app.origins || [],
  };
  if (!demo && app.session !== false) {
    if (!fs.existsSync(session))
      throw Error(
        "Save a session using npm run login -- " + app.id + " " + item.env,
      );
    options.storageState = session;
  }
  const cases = await explore(provider, options, plan, item, demo);
  update({ stage: "Codify" });
  if (!Array.isArray(cases) || !cases.length || cases.length > 20)
    throw Error("Expected 1–20 cases");
  const names = new Set();
  const { origins, ...use } = options;
  let source =
    "import {test,expect} from '@playwright/test'\nimport {guard,perform} from './actions.js'\n";
  for (const c of cases) {
    if (
      typeof c.title !== "string" ||
      !c.title.trim() ||
      names.has(c.title) ||
      !Array.isArray(c.covers) ||
      !c.covers.length ||
      !c.covers.every((i) => Number.isInteger(i) && plan.requirements[i]) ||
      !Array.isArray(c.steps) ||
      c.steps.length > 35 ||
      !assertion(c.steps.at(-1))
    )
      throw Error("Invalid or duplicate test case");
    names.add(c.title);
    source +=
      "test(" +
      json(c.title) +
      ",async ({page,context,baseURL})=>{\n  await guard(context,baseURL," +
      json(origins) +
      ")\n  await page.goto(baseURL)\n";
    for (const s of c.steps)
      source += "  await perform(page," + json(action(s)) + ",expect)\n";
    source += "})\n";
  }
  if (
    plan.requirements.some((_, i) => !cases.some((c) => c.covers.includes(i)))
  )
    throw Error("Incomplete requirement coverage");
  write("ticket.spec.js", source);
  write(
    "playwright.config.js",
    "export default " +
      json({
        outputDir: "./evidence",
        workers: 1,
        retries: 0,
        timeout: 45000,
        use: { ...use, video: "on", screenshot: "only-on-failure" },
        reporter: [["json", { outputFile: "results.json" }]],
      }),
  );
  write(
    "cases.yaml",
    YAML.stringify({
      workItem: item.id,
      environment: item.env,
      requirements: plan.requirements,
      cases,
    }),
  );
  update({ stage: "Run specs", count: cases.length });
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
  };
  try {
    await promisify(execFile)(
      process.execPath,
      [cli, "test", "--config=playwright.config.js"],
      { env },
    );
  } catch (e) {
    if (!fs.existsSync("results.json"))
      throw Error("Playwright could not run. Check Chromium installation.");
  }
  const report = JSON.parse(fs.readFileSync("results.json"));
  const results = report.suites
    .flatMap((s) => s.specs)
    .map((s) => {
      const r = s.tests[0].results[0];
      return {
        title: s.title,
        status: r.status,
        duration: r.duration,
        error: r.error?.message?.replace(/\x1b\[[0-9;]*m/g, "").slice(0, 900),
        video: r.attachments.find((a) => a.name === "video")?.path,
      };
    });
  const failure = results.find((r) => r.status !== "passed");
  const verdict =
    report.errors.length ||
    results.length !== cases.length ||
    results.some((r) => !r.video || !fs.existsSync(r.video))
      ? "inconclusive"
      : !failure
        ? "pass"
        : results.some(
              (r) => r.status === "failed" && /expect\(/i.test(r.error),
            )
          ? "fail"
          : "inconclusive";
  return {
    results: results.map(({ video, ...r }) => ({
      ...r,
      video: video && path.relative(dir, video),
    })),
    verdict,
    note: failure
      ? failure.title + " — " + (failure.error || failure.status)
      : verdict === "pass"
        ? "All checks passed"
        : "Incomplete results or missing video",
  };
}
process.once("message", async (args) => {
  try {
    update({ done: await run(args) });
  } catch (e) {
    update({
      done: { verdict: "inconclusive", note: e.message.slice(0, 1200) },
    });
  }
});
