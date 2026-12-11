import { readFileSync } from "node:fs";
import { inspectLinks } from "./sources.js";
try {
  const [workstream, number] = process.argv.slice(2);
  const config = JSON.parse(readFileSync("config.json", "utf8"));
  const app = config.apps.find((a) => a.id === workstream);
  if (!app || !/^[1-9]\d{0,9}$/.test(number))
    throw Error(
      "Usage: node --env-file-if-exists=.env check-links.js <workstream-id> <ticket-id>",
    );
  const links = await inspectLinks(app, Number(number));
  console.log("Resolved " + links.length + " GitHub PR(s).");
  for (const link of links) console.log(link);
} catch (error) {
  console.error(
    error instanceof SyntaxError
      ? "Invalid configuration or service response"
      : error.message,
  );
  process.exitCode = 1;
}
