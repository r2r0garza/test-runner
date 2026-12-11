import test from "node:test";
import assert from "node:assert/strict";
import {
  environment,
  pullRequest,
  list,
  readTicket,
  publish,
} from "../sources.js";
import { validateResolution, ask } from "../ai.js";
import { fixture, samples } from "../demo.js";
import { action } from "../actions.js";
test("only the two ready states route to a target", () => {
  assert.equal(environment("Ready to Test"), "DEV");
  assert.equal(environment("Ready to Test QA/UAT"), "TEST");
  assert.throws(() => environment("Ready for Prod"));
});
test("resolve direct and mapped GitHub links without guessing", () => {
  const url = "vstfs:///GitHub/PullRequest/abc%2F123";
  assert.equal(
    pullRequest({ repositories: { abc: "org/repo" } }, url),
    "org/repo/pull/123",
  );
  assert.equal(
    pullRequest({}, "https://github.com/org/repo/pull/123/files"),
    "org/repo/pull/123",
  );
  assert.throws(() => pullRequest({}, url));
});
test("overrides require quotes of the original, the comment and an addition", () => {
  const { ticket, plan } = fixture(samples[0]);
  assert.equal(validateResolution(ticket, plan), plan);
  for (const field of ["original", "commentId", "link", "quote", "added"]) {
    const bad = structuredClone(plan);
    bad.superseded[0][field] = "invented";
    assert.throws(() => validateResolution(ticket, bad));
  }
  ticket.prs[0].diff = ticket.prs[0].diff.replace("+", "-");
  assert.throws(() => validateResolution(ticket, plan));
  assert.throws(() =>
    validateResolution(ticket, {
      ...plan,
      superseded: [],
      unresolved: ["conflict"],
    }),
  );
});
test("arbitrary model code cannot be used as a browser action", () => {
  assert.throws(() => action({ op: "eval", by: "text", name: "example" }));
});
test("mocked WIQL, paginated comments, diff and stale verdict protection", async (t) => {
  const app = { organization: "org", project: "Web", area: "Web\\Sales" };
  process.env.ADO_PAT = "test";
  process.env.GITHUB_TOKEN = "fake";
  let posted = 0,
    rev = 2;
  const work = {
    id: 12,
    fields: {
      "System.Title": "Story",
      "System.State": "Ready to Test",
      "System.Description": "description",
      "Microsoft.VSTS.Common.AcceptanceCriteria": "criteria",
    },
    relations: [{ url: "https://github.com/org/store/pull/1" }],
  };
  t.mock.method(global, "fetch", async (url, init) => {
    const send = Response.json.bind(Response);
    if (url.includes("/wiql")) {
      assert.match(init.body, /AreaPath/);
      return send({ workItems: [work] });
    }
    if (url.includes("workitemsbatch"))
      return send({ value: [{ ...work, rev }] });
    if (url.includes("/comments")) {
      if (init.method === "POST") {
        posted++;
        rev++;
        return send({});
      }
      return url.includes("Token=more")
        ? send({ comments: [{ id: 2, text: "new" }] })
        : send({
            comments: [{ id: 1, text: "old" }],
            continuationToken: "more",
          });
    }
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(init.headers.Accept, "application/vnd.github.diff");
      assert.equal(init.headers.Authorization, "Bearer fake");
      return new Response("diff --git a/file b/file\n+new");
    }
    return send({ ...work, rev });
  });
  const [item] = await list(app);
  const ticket = await readTicket(app, item);
  assert.equal(ticket.comments.length, 2);
  assert.equal(ticket.prs.length, 1);
  assert.equal(ticket.criteria, "criteria");
  assert.equal(await publish(app, item, "pass"), 3);
  await assert.rejects(publish(app, item, "pass"), /changed/);
  assert.equal(posted, 1);
});
test("all HTTP providers decode structured decisions", async (t) => {
  process.env.OPENAI_API_KEY = "fake";
  process.env.ANTHROPIC_API_KEY = "fake";
  t.mock.method(global, "fetch", async (url) =>
    Response.json(
      url.includes("anthropic.com")
        ? { content: [{ type: "text", text: '{"steps":[]}' }] }
        : { choices: [{ message: { content: '{"steps":[]}' } }] },
    ),
  );
  for (const type of ["openai", "anthropic", "compatible"])
    assert.deepEqual(
      await ask(
        { type, model: "sample", baseURL: "http://localhost/v1" },
        "explore",
        {},
      ),
      { steps: [] },
    );
});

test("direct lookup accepts Active tickets and checks project without WIQL", async (t) => {
  const { lookup } = await import("../sources.js");
  process.env.ADO_PAT = "test";
  t.mock.method(global, "fetch", async (url) => {
    assert.match(url, /wit\/workitems\/1900\?fields=/);
    return Response.json({
      rev: 4,
      fields: {
        "System.Title": "Tracking",
        "System.TeamProject": "Shop",
        "System.State": "Active",
      },
    });
  });
  assert.deepEqual(await lookup({ project: "Shop" }, 1900), {
    id: 1900,
    state: "Active",
    title: "Tracking",
    rev: 4,
  });
  await assert.rejects(lookup({ project: "Other" }, 1900), /another project/);
});
test("ADO comments are ordered chronologically before planning even across pages", async (t) => {
  process.env.ADO_PAT = "test";
  t.mock.method(global, "fetch", async (url) => {
    if (!url.includes("/comments"))
      return Response.json({ fields: { "System.State": "Active" }, rev: 1 });
    return Response.json(
      url.includes("Token=next")
        ? {
            comments: [
              { id: 8, text: "Use red", createdDate: "2025-01-10T10:00:00Z" },
            ],
          }
        : {
            comments: [
              { id: 3, text: "Use blue", createdDate: "2025-01-11T10:00:00Z" },
            ],
            continuationToken: "next",
          },
    );
  });
  const ticket = await readTicket(
    { organization: "org", project: "web" },
    { id: 77, state: "Active", rev: 1 },
  );
  assert.deepEqual(
    ticket.comments.map((c) => c.text),
    ["Use red", "Use blue"],
  );
  assert.equal(ticket.prs.length, 0);
});
