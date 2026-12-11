import { chromium } from "playwright";
import fs from "node:fs";
import { createInterface } from "node:readline/promises";
const [id, env] = process.argv.slice(2);
const app = JSON.parse(fs.readFileSync("config.json")).apps.find(
  (a) => a.id === id,
);
if (!app || !/^[\w-]+$/.test(id) || !["DEV", "TEST"].includes(env))
  throw Error("Use npm run login -- app-id DEV|TEST");
process.umask(0o077);
fs.mkdirSync(".local/sessions", { recursive: true });
const browser = await chromium.launch({ headless: false });
const term = createInterface({ input: process.stdin, output: process.stdout });
try {
  const page = await browser.newPage();
  await page.goto(app[env]);
  await term.question(
    "Complete sign-in in Chromium, then press Enter to save this session. ",
  );
  await page
    .context()
    .storageState({
      path: ".local/sessions/" + id + "-" + env + ".json",
      indexedDB: true,
    });
} finally {
  term.close();
  await browser.close();
}
