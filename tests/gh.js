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
