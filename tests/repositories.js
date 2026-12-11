import test from "node:test";
import assert from "node:assert/strict";
import { linkedPullRequests, readTicket } from "../sources.js";
const app = {
  organization: "org",
  project: "Web",
  repositories: { frontend: "owner/fe-repo", backend: "owner/be-repo" },
};
const item = { id: 12, rev: 1, state: "Active" };
const relation = (key, n) => ({
  url: "vstfs:///GitHub/PullRequest/" + key + "%2F" + n,
});
process.env.GITHUB_TOKEN = "mock";
process.env.ADO_PAT = "mock";

test("aliases resolve frontend and backend PRs on one ticket and fetch only matching diffs", async (t) => {
  const relations = [relation("aa", 1), relation("bb", 2), relation("bb", 2)];
  const diffs = [];
  t.mock.method(global, "fetch", async (url, { headers }) => {
    if (url.includes("/comments")) return Response.json({ comments: [] });
    if (url.includes("dev.azure.com"))
      return Response.json({
        fields: { "System.State": item.state },
        rev: 1,
        relations,
      });
    assert.equal(headers.Authorization, "Bearer mock");
    if (headers.Accept === "application/vnd.github.diff") {
      diffs.push(url);
      return new Response("diff --git a/file b/file\n+new");
    }
    if (url.endsWith("fe-repo/pulls/1"))
      return Response.json({ body: "Fixes AB#12." });
    if (url.endsWith("be-repo/pulls/2"))
      return Response.json({ title: "[ab#12] updated" });
    if (url.endsWith("be-repo/pulls/1"))
      return Response.json({ body: "AB#123" });
    return new Response(null, { status: 404 });
  });
  const ticket = await readTicket(app, item);
  assert.deepEqual(
    ticket.prs.map((p) => p.link),
    ["owner/fe-repo/pull/1", "owner/be-repo/pull/2"],
  );
  assert.equal(diffs.length, 2);
});

test("matching PR numbers need enough independent links and consistent references", async (t) => {
  const links = [relation("aa", 7), relation("bb", 7)];
  t.mock.method(global, "fetch", async () => Response.json({ body: "AB#12" }));
  await assert.rejects(
    linkedPullRequests(app, item, links.slice(0, 1)),
    /Cannot confirm.*aa/,
  );
  assert.equal((await linkedPullRequests(app, item, links)).length, 2);
});
test("never rely on the PR number or another repository returning 404", async (t) => {
  t.mock.method(global, "fetch", async (url) =>
    url.includes("fe-repo")
      ? Response.json({ body: "no work item" })
      : new Response(null, { status: 404 }),
  );
  await assert.rejects(
    linkedPullRequests(app, item, [relation("abc", 7)]),
    /Cannot confirm.*abc/,
  );
});
test("explicit mappings and GitHub links skip metadata requests", async (t) => {
  t.mock.method(global, "fetch", async () => assert.fail("unexpected lookup"));
  const links = await linkedPullRequests(
    { repositories: { abc: "owner/fe-repo" } },
    item,
    [relation("abc", 7), { url: "https://github.com/owner/fe-repo/pull/7" }],
  );
  assert.deepEqual(links, ["owner/fe-repo/pull/7"]);
});
