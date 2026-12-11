import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync } from "node:fs";
mkdirSync(".local", { recursive: true });
import assert from "node:assert/strict";
import YAML from "yaml";
const PORT = "4399";
const server = spawn(process.execPath, ["server.js"], {
  env: {
    ...process.env,
    DEMO: "1",
    DEMO_DIR: mkdtempSync(".local/testlane-"),
    PORT,
  },
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
try {
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw Error("Demo failed to start");
    }),
  ]);
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + PORT);
  await page.getByRole("button", { name: "Run by ticket ID" }).click();
  assert.equal(await page.locator("[name=post]").isChecked(), false);
  await page.locator("[name=ticket]").fill("9999");
  await page.getByText("Run ticket", { exact: true }).click();
  await page.getByRole("alert").waitFor();
  await page.locator("[name=ticket]").fill("1900");
  await page.locator("[name=target]").selectOption("TEST");
  await page.getByText("Run ticket", { exact: true }).click();
  await page.getByText("Single run · ADO state: Active").waitFor();
  await page.locator("article video").waitFor();
  await page.getByText("Comment update · No linked PRs").waitFor();
  const state = await (
    await page.request.get("http://127.0.0.1:" + PORT + "/state")
  ).json();
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].item.env, "TEST");
  assert.equal(state.runs[0].postEnabled, false);
  assert.equal(state.runs[0].verdict, "pass");
  assert.equal(state.items.length, 6);
  await page.getByLabel("Close").click();
  await page.getByText("Run pending (6)").click();
  let runs = [];
  for (let i = 0; i < 90; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    runs = (
      await (
        await page.request.get("http://127.0.0.1:" + PORT + "/state")
      ).json()
    ).runs;
    if (runs.length === 7 && runs.every((r) => r.end)) break;
  }
  console.log(runs.map((r) => [r.item.id, r.verdict, r.end - r.start]));
  assert.equal(runs.filter((r) => r.verdict === "pass").length, 6);
  assert.equal(runs.find((r) => r.item.id === 1839).verdict, "fail");
  for (const run of runs) {
    const base = "http://127.0.0.1:" + PORT + "/files/" + run.id + "/";
    const video = await page.request.get(base + run.results[0].video);
    assert.ok(video.ok() && (await video.body()).length > 100);
    const clean = await (await page.request.get(base + "ticket.json")).json();
    const raw = await (await page.request.get(base + "ticket.raw.json")).json();
    assert.deepEqual(clean.criteria, [raw.criteria]);
    const cases = YAML.parse(
      await (await page.request.get(base + "cases.yaml")).text(),
    );
    assert.equal(cases.cases[0].title, run.results[0].title);
  }
  await page.reload();
  await page.getByText("Show free shipping on eligible orders").click();
  await page.getByText("Superseded requirement").waitFor();
  await page.waitForFunction(
    () => document.querySelector("video")?.readyState >= 1,
  );
  await page.getByLabel("Close").click();
  await page.getByText("Run history").click();
  await page.locator("input[type=search]").fill("1839");
  assert.equal(await page.locator("tbody tr").count(), 1);
  assert.deepEqual(errors, []);
  console.log(
    "Seven recorded runs, verdicts, YAML, video playback metadata and dashboard verified.",
  );
} finally {
  await browser?.close();
  server.kill();
}
