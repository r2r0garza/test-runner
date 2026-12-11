import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { readTicket, linkedPullRequests } from "../sources.js";

const app = {
  organization: "org",
  project: "Web",
  repositories: { frontend: "org/front", backend: "org/back" },
};
const item = { id: 42, state: "Active", rev: 1 };
const relations = [
  { url: "vstfs:///GitHub/PullRequest/aa%2F15" },
  { url: "https://github.com/org/back/pull/7" },
];
delete process.env.GITHUB_TOKEN;
process.env.ADO_PAT = "private";

test("no GITHUB_TOKEN uses gh for alias lookup and direct and matched diffs", async (t) => {
  t.mock.method(global, "fetch", async (url) => {
    assert.equal(new URL(url).hostname, "dev.azure.com");
    return Response.json(
      url.includes("/comments")
        ? { comments: [] }
        : { rev: 1, fields: { "System.State": "Active" }, relations },
    );
  });
  const calls = [];
  t.mock.method(childProcess, "execFile", (file, args, options, callback) => {
    assert.equal(file, "gh");
    assert.deepEqual(args.slice(0, 6), [
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "--header",
    ]);
    assert.equal(options.env.GH_PROMPT_DISABLED, "1");
    assert.equal(options.env.ADO_PAT, undefined);
    const path = args.at(-1);
    calls.push(path);
    if (path === "repos/org/back/pulls/15")
      return callback({ code: 1 }, "", "gh: Not Found (HTTP 404)");
    if (args[6] === "Accept: application/vnd.github+json")
      return callback(null, JSON.stringify({ body: "Fixes AB#42" }));
    assert.equal(args[6], "Accept: application/vnd.github.diff");
    callback(null, "diff --git a/file b/file\n+OK\n");
  });
  const ticket = await readTicket(app, item);
  assert.equal(calls.length, 4);
  assert.deepEqual(ticket.prs.map((p) => p.link).sort(), [
    "org/back/pull/7",
    "org/front/pull/15",
  ]);
  assert.ok(ticket.prs.every((p) => p.diff.endsWith("+OK\n")));
});

test("explicit gh ignores stale tokens and reports authentication failures without leaking output", async (t) => {
  process.env.GITHUB_TOKEN = "stale";
  process.env.GH_TOKEN = "stale";
  t.after(() => {
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
  });
  t.mock.method(childProcess, "execFile", (file, args, options, callback) => {
    assert.equal(options.env.GITHUB_TOKEN, undefined);
    assert.equal(options.env.GH_TOKEN, undefined);
    callback({ code: 4 }, "", "private error");
  });
  await assert.rejects(
    linkedPullRequests({ ...app, githubAuth: "gh" }, item, relations),
    (e) =>
      e.message.includes("gh auth login") && !e.message.includes("private"),
  );
});

test("missing CLI reports installation instructions and permission failures remain visible", async (t) => {
  let code = "ENOENT";
  t.mock.method(childProcess, "execFile", (_file, _args, _opts, cb) =>
    cb({ code }, "", "gh: Forbidden (HTTP 403)"),
  );
  await assert.rejects(linkedPullRequests(app, item, relations), /Install gh/);
  code = 1;
  await assert.rejects(linkedPullRequests(app, item, relations), /HTTP 403/);
});

test("two linked PR titles can reference the same AB ticket and both diffs are read", async (t) => {
  const refs = [1234, 5678].map((n) => ({
    url: "vstfs:///GitHub/PullRequest/xyz%2F" + n,
  }));
  const work = { ...item, id: 12345 };
  t.mock.method(global, "fetch", async (url) =>
    Response.json(
      url.includes("/comments")
        ? { comments: [] }
        : { rev: 1, fields: { "System.State": work.state }, relations: refs },
    ),
  );
  const calls = [];
  t.mock.method(childProcess, "execFile", (_file, args, _opts, cb) => {
    const path = args.at(-1);
    if (path.includes("back"))
      return cb(null, JSON.stringify({ title: "AB#123456 unrelated" }));
    if (args[6].endsWith(".diff")) {
      calls.push(path);
      return cb(null, "diff --git a/x b/x\n+new");
    }
    return cb(
      null,
      JSON.stringify({
        title: path.endsWith("1234")
          ? "feature_AB#12345_checkout"
          : "[ab\u200b＃ 12345] Cart",
        body: null,
      }),
    );
  });
  const ticket = await readTicket(app, work);
  assert.deepEqual(
    ticket.prs.map((p) => p.link),
    ["org/front/pull/1234", "org/front/pull/5678"],
  );
  assert.equal(calls.length, 2);
});

test("PR diagnostics show both numbers and distinguish inaccessible repositories from mismatches", async (t) => {
  t.mock.method(childProcess, "execFile", (_file, args, _opts, cb) => {
    if (args.at(-1).includes("back")) return cb({ code: 1 }, "", "HTTP 404");
    cb(
      null,
      JSON.stringify({
        title: args.at(-1).endsWith("15") ? "AB#421" : "AB#42",
      }),
    );
  });
  await assert.rejects(
    linkedPullRequests(app, item, [
      relations[0],
      { url: "vstfs:///GitHub/PullRequest/aa%2F20" },
    ]),
    (error) => {
      assert.match(
        error.message,
        /#15 unresolved.*front no matching reference.*back 404/,
      );
      assert.match(error.message, /#20 matched.*front title match/);
      return true;
    },
  );
});

test("two 404s trigger one repository check with the same saved gh account", async (t) => {
  const { githubIdentity } = await import("../sources.js");
  const calls = [];
  t.mock.method(childProcess, "execFile", (_file, args, options, cb) => {
    assert.equal(options.env.GH_TOKEN, undefined);
    const endpoint = args.at(-1);
    calls.push(endpoint);
    if (endpoint === "user") return cb(null, JSON.stringify({ login: "qa" }));
    cb({ code: 1 }, "", "gh: Not Found (HTTP 404)");
  });
  const workstream = { ...app, repositories: { frontend: "org/front" } };
  assert.deepEqual(await githubIdentity(workstream), {
    mode: "gh",
    login: "qa",
  });
  await assert.rejects(
    linkedPullRequests(workstream, item, [
      relations[0],
      { url: "vstfs:///GitHub/PullRequest/aa%2F16" },
    ]),
    /repository also returned 404/,
  );
  assert.deepEqual(calls, [
    "user",
    "repos/org/front/pulls/15",
    "repos/org/front/pulls/16",
    "repos/org/front",
  ]);
});

test("diagnostic detects PR-only 404s on accessible repos even with explicit mappings", async (t) => {
  const { inspectLinks } = await import("../sources.js");
  t.mock.method(global, "fetch", async () =>
    Response.json({ relations: [relations[0]] }),
  );
  t.mock.method(childProcess, "execFile", (_file, args, _opts, cb) => {
    if (args.at(-1) === "repos/org/front")
      return cb(null, '{"full_name":"org/front"}');
    cb({ code: 1 }, "", "HTTP 404");
  });
  await assert.rejects(
    inspectLinks({ ...app, repositories: { aa: "org/front" } }, 42),
    /repository readable/,
  );
});
