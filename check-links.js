import { readFileSync } from "node:fs";
import { inspectLinks, githubIdentity } from "./sources.js";
try {
  const [workstream, number] = process.argv.slice(2);
  const config = JSON.parse(readFileSync("config.json", "utf8"));
  const app = config.apps.find((a) => a.id === workstream);
  if (!app || !/^[1-9]\d{0,9}$/.test(number))
    throw Error(
      "Usage: node --env-file-if-exists=.env check-links.js <workstream-id> <ticket-id>",
    );
  const { mode, login } = await githubIdentity(app);
  console.log(
    "Testlane uses github.com as @" +
      login +
      " via " +
      (mode === "gh" ? "saved gh login" : "GITHUB_TOKEN"),
  );
  if (mode === "gh" && (process.env.GH_TOKEN || process.env.GITHUB_TOKEN))
    console.log(
      "Environment tokens are ignored in gh mode. A standalone gh command may use another account.",
    );
  const repos = [...new Set(Object.values(app.repositories ?? {}))];
  console.log(
    "Workstream " +
      app.id +
      " repositories: " +
      (repos.join(", ") || "none configured"),
  );
  const browserUrl = process.argv[4];
  if (browserUrl) {
    const match = browserUrl.match(
      /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i,
    );
    if (!match)
      throw Error("Expected a GitHub PR URL as the optional third argument.");
    const repo = match[1];
    console.log(
      repos.some((r) => r.toLowerCase() === repo.toLowerCase())
        ? "Browser repository matches configuration."
        : "Browser repository " +
            repo +
            " is missing from this app's repositories. Add it for ADO key matching.",
    );
  }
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
