import { readFileSync, existsSync } from "node:fs";
import { ask } from "./ai.js";

try {
  const config = existsSync("config.json")
    ? JSON.parse(readFileSync("config.json", "utf8"))
    : {};
  const app = config.apps?.find((a) => a.id === process.argv[2]);
  if (process.argv[2] && !app) throw Error("Unknown workstream ID");
  const configured = app?.provider ?? config.provider;
  const provider =
    configured?.type === "copilot" ? configured : { type: "copilot" };
  console.log(
    "Checking Copilot with a synthetic prompt. No ticket or browser data is sent.",
  );
  const result = await ask(provider, 'Return exactly {"ok":true}.', {});
  if (result?.ok !== true)
    throw Error("Copilot responded with unexpected JSON.");
  console.log("Copilot responded successfully through Testlane.");
} catch (e) {
  console.error(
    e instanceof SyntaxError
      ? "Invalid config.json"
      : e.message.replace(
          /Run node --env-file-if-exists=.env check-copilot.js to test without ticket data\./,
          "No recognized error details. Check copilot --version and the CLI logs locally.",
        ),
  );
  process.exitCode = 1;
}
