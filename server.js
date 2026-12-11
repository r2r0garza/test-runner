import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { list, environment, publish, lookup } from "./sources.js";
import { apps, samples, demoPage, demoTickets } from "./demo.js";

process.umask(0o077);
const port = Number(process.env.PORT || 4317);
const host = "127.0.0.1:" + port;
const demo = !fs.existsSync("config.json") || process.env.DEMO === "1";
const config = demo ? { apps } : JSON.parse(fs.readFileSync("config.json"));
const root = path.resolve(
  (demo && process.env.DEMO_DIR) || ".local",
  demo ? "demo" : "live",
);
fs.mkdirSync(root, { recursive: true });
const file = root + "/state.json";
const db = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file))
  : { items: [], runs: [] };
const appFor = (item) => config.apps.find((a) => a.id === item.app);
const key = (item) => item.app + "-" + item.id;
if (new Set(config.apps.map((a) => a.id)).size !== config.apps.length)
  throw Error("Duplicate app IDs");
for (const a of config.apps) {
  if (!/^[\w-]+$/.test(a.id)) throw Error("Invalid app ID");
  if (!demo)
    for (const e of ["DEV", "TEST"])
      if (!/^https?:$/.test(new URL(a[e]).protocol))
        throw Error("Invalid target");
}
const save = () => {
  fs.writeFileSync(file + ".tmp", JSON.stringify(db));
  fs.renameSync(file + ".tmp", file);
};
const current = (item) => db.runs.find((r) => r.key === key(item));
const busy = new Set();
function finish(r) {
  r.end = Date.now();
  r.stage = "Complete";
  save();
}
for (const r of db.runs)
  if (!r.end) {
    r.verdict = "inconclusive";
    r.note = "Server restarted. Check ADO before rerunning.";
    finish(r);
  }
function enqueue(item, manual = false, post = false) {
  const runKey = manual ? "single:" + key(item) : key(item);
  if (db.runs.some((r) => r.key === runKey && !r.end)) return;
  const run = {
    id: randomUUID(),
    item,
    key: runKey,
    manual,
    postEnabled: !demo && (!manual || post),
    stage: "Queued",
    queued: Date.now(),
  };
  db.runs.unshift(run);
  save();
  return run.id;
}
function pump() {
  for (const r of [...db.runs].reverse()) {
    if (busy.size >= (config.concurrency || 2)) break;
    if (r.stage !== "Queued" || busy.has(r.item.app)) continue;
    busy.add(r.item.app);
    execute(r)
      .catch((e) => {
        r.note = e.message;
        r.verdict = "inconclusive";
      })
      .finally(() => {
        finish(r);
        busy.delete(r.item.app);
        pump();
      });
  }
}
async function execute(r) {
  const { item } = r;
  const app = { ...appFor(item) };
  if (demo) app[item.env] = "http://" + host + "/sample/" + item.id;
  r.start = Date.now();
  r.stage = "Starting";
  save();
  const dir = root + "/" + r.id;
  fs.mkdirSync(dir);
  const worker = fork("./worker.js", [], { detached: true });
  const result = await new Promise((resolve) => {
    const stop = (data) => {
      clearTimeout(timer);
      resolve(data);
      try {
        process.kill(-worker.pid, "SIGKILL");
      } catch {
        worker.kill();
      }
    };
    const timer = setTimeout(
      () =>
        stop({
          verdict: "inconclusive",
          note: "18 minute test budget reached",
        }),
      18 * 60000,
    );
    worker.on("message", (patch) => {
      if (patch.done) return stop(patch.done);
      Object.assign(r, patch);
      save();
    });
    worker.once("error", (e) =>
      stop({ verdict: "inconclusive", note: e.message }),
    );
    worker.once("exit", () => {
      clearTimeout(timer);
      resolve({ verdict: "inconclusive", note: "Worker exited early" });
    });
    worker.send({
      item,
      app,
      provider: app.provider || config.provider,
      dir,
      demo,
    });
  });
  Object.assign(r, result);
  r.stage = "Report";
  save();
  const passed = r.results?.filter((x) => x.status === "passed").length || 0;
  const summary =
    "[Testlane #" +
    r.id.slice(0, 8) +
    "] " +
    item.env +
    " · " +
    r.verdict.toUpperCase() +
    " · " +
    passed +
    "/" +
    (r.count || 0) +
    " checks passed. " +
    (r.results
      ?.filter((x) => x.status !== "passed")
      .map((x) => x.title)
      .join(", ") ||
      (r.verdict === "inconclusive"
        ? "Review the run details in Testlane."
        : ""));
  if (r.postEnabled) {
    try {
      r.postRev = await publish(
        app,
        item,
        summary.replace(/[<>&]/g, " ").slice(0, 1000),
      );
      r.posted = true;
      const prior = current(item);
      if (
        r.manual &&
        prior?.end &&
        (prior.postRev ?? prior.item.rev) === item.rev
      )
        prior.postRev = r.postRev;
      const cached = db.items.find((i) => key(i) === key(item));
      if (cached?.rev === item.rev)
        db.items = db.items.map((i) =>
          i === cached ? { ...i, rev: r.postRev } : i,
        );
    } catch (e) {
      r.postError = e.message;
    }
  }
  r.files = fs
    .readdirSync(dir, { recursive: true })
    .filter((f) =>
      /^(ticket\.json|ticket\.raw\.json|requirements\.json|exploration\.json|ticket\.spec\.js|actions\.js|playwright\.config\.js|cases\.yaml|results\.json)$|\.(webm|png)$/.test(
        f,
      ),
    );
  fs.writeFileSync(
    dir + "/report.json",
    JSON.stringify({ ...r, summary }, null, 2),
  );
  r.files.push("report.json");
}
let syncing = false;
async function sync() {
  if (syncing) return;
  syncing = true;
  try {
    const items = demo
      ? samples
      : (
          await Promise.all(
            config.apps.map(async (a) =>
              (await list(a)).map((i) => ({ ...i, app: a.id })),
            ),
          )
        ).flat();
    db.items = items.map((i) => ({ ...i, env: environment(i.state) }));
    db.error = null;
    db.synced = Date.now();
    if (config.autoRun)
      for (const i of db.items) {
        const last = current(i);
        if (
          !last ||
          (last.end && last.item.rev !== i.rev && last.postRev !== i.rev)
        )
          enqueue(i);
      }
    pump();
  } catch (e) {
    db.error = e.message;
  } finally {
    syncing = false;
    save();
  }
}
const mime = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".webm": "video/webm",
};
function sendFile(res, file, artifact = false) {
  const ext = path.extname(file);
  res.setHeader("Content-Type", mime[ext] || "text/plain; charset=utf-8");
  if (artifact && ![".webm", ".png"].includes(ext))
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="' + path.basename(file) + '"',
    );
  res.setHeader("Content-Length", fs.statSync(file).size);
  fs.createReadStream(file).pipe(res);
}
const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  const url = req.url;
  if (/%(?![a-fA-F0-9]{2})/.test(url)) return res.writeHead(400).end();
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== "http://" + host)
  )
    return res.writeHead(403).end();
  if (req.method === "POST") {
    if (req.headers["x-testlane"] !== "1") return res.writeHead(403).end();
    if (url.startsWith("/single/")) {
      const [, appId, number, env] =
        url.match(/^\/single\/([\w-]+)\/([1-9]\d{0,9})\/(DEV|TEST)$/) || [];
      const app = config.apps.find((a) => a.id === appId);
      const id = Number(number);
      if (!app || id > 2147483647)
        return res
          .writeHead(400)
          .end("Check the ticket ID, workstream and target.");
      try {
        const ticket = demo
          ? demoTickets.find((t) => t.id === id && t.app === appId)
          : await lookup(app, id);
        if (!ticket)
          return res
            .writeHead(404)
            .end(
              "No matching sample in this workstream. Try Storefront #1900.",
            );
        const runId = enqueue(
          { ...ticket, app: appId, env },
          true,
          req.headers["x-post-verdict"] === "1",
        );
        if (!runId)
          return res
            .writeHead(409)
            .end(
              "A single run for this ticket is already in progress. Check Run history.",
            );
        pump();
        return res.writeHead(202).end(runId);
      } catch (e) {
        return res.writeHead(502).end("Ticket lookup failed. " + e.message);
      }
    }
    if (url === "/sync") await sync();
    else if (url.startsWith("/run/")) {
      const selected = db.items.filter((i) => {
        const last = current(i);
        return (
          url === "/run/" + key(i) ||
          (url === "/run/all" &&
            (!last ||
              (last.end && last.item.rev !== i.rev && last.postRev !== i.rev)))
        );
      });
      if (!selected.length || db.error) return res.writeHead(409).end();
      selected.forEach((item) => enqueue(item));
      pump();
    } else return res.writeHead(404).end();
    return res.end("ok");
  }
  if (url === "/state") {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ...db,
        demo,
        syncing,
        apps: config.apps.map((a) => ({
          id: a.id,
          name: a.name,
          provider: (a.provider || config.provider)?.type,
        })),
      }),
    );
  }
  if (demo && url.startsWith("/sample/"))
    return res
      .writeHead(200, { "Content-Type": "text/html" })
      .end(demoPage(url.slice(8)));
  if (url.startsWith("/files/")) {
    const [, , id, ...parts] = url.split("/");
    let name;
    try {
      name = decodeURI(parts.join("/"));
    } catch {
      return res.writeHead(400).end();
    }
    if (db.runs.find((r) => r.id === id)?.files?.includes(name))
      return sendFile(res, root + "/" + id + "/" + name, true);
  }
  if (["/", "/app.js", "/style.css"].includes(url))
    return sendFile(res, "public" + (url === "/" ? "/index.html" : url));
  res.writeHead(404).end();
});
server.listen(port, "127.0.0.1", () => {
  console.log("Testlane at http://" + host);
  sync();
  if (config.pollSeconds)
    setInterval(sync, Math.max(config.pollSeconds, 30) * 1000);
});
