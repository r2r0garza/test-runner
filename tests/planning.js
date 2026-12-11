import test from "node:test";
import assert from "node:assert/strict";
import { resolveTicket, writeCases } from "../planning.js";
import { fits, validateResolution } from "../ai.js";
import { fixture, samples } from "../demo.js";

test("small ticket retains full sources and a single model call", async () => {
  const { ticket, plan } = fixture(samples[0]);
  let calls = 0;
  const actual = await resolveTicket(
    {},
    ticket,
    undefined,
    async (provider, instruction, data) => {
      calls++;
      assert.equal(data, ticket);
      return plan;
    },
  );
  assert.equal(calls, 1);
  assert.equal(actual, plan);
});

test("large ticket processes all evidence, merging a late diff with an earlier comment", async () => {
  const { ticket, plan } = fixture(samples[0]);
  const criteria = Array.from({ length: 19 }, (_, i) => "Criterion " + (i + 2));
  ticket.criteria += "/" + criteria.join("/");
  plan.requirements.push(...criteria);
  ticket.description = "Description — example\n".repeat(500);
  ticket.comments.unshift({
    id: 7,
    text: "Another comment 中文 🧪\n".repeat(7000),
  });
  ticket.prs.unshift({
    link: "example/store/pull/41",
    diff: "diff --git a/a b/a\n" + "+unrelated\n".repeat(20000),
  });
  ticket.prs[1].diff = '+translation "🍉"\n'.repeat(6000) + ticket.prs[1].diff;
  const reconstructed = new Map();
  const stages = [];
  let calls = 0;
  const actual = await resolveTicket(
    {},
    ticket,
    (s) => stages.push(s),
    async (provider, instruction, data) => {
      assert.ok(fits(provider, instruction, data));
      if (data.parts) {
        calls++;
        const quotes = [];
        for (const [index, part] of data.parts.entries()) {
          const key = part.id || part.link;
          reconstructed.set(key, (reconstructed.get(key) || "") + part.text);
          if (part.id === 3) quotes.push({ index, text: part.text });
          if (part.text.includes("Free shipping") && part.link)
            quotes.push({ index, text: '+label = "Free shipping"' });
        }
        return { quotes };
      }
      assert.equal(data.criteria, ticket.criteria);
      assert.equal(data.description, ticket.description);
      assert.equal(data.excerpts[0].id, 3);
      assert.equal(data.excerpts[1].link, ticket.prs[1].link);
      return plan;
    },
  );
  assert.ok(calls >= 5);
  assert.equal(stages.at(-1), "Requirements");
  for (const c of ticket.comments)
    assert.equal(reconstructed.get(c.id), c.text);
  for (const pr of ticket.prs)
    assert.equal(reconstructed.get(pr.link), pr.diff);
  assert.equal(validateResolution(ticket, actual).requirements.length, 20);
});

test("unverified excerpts stop planning", async () => {
  const { ticket } = fixture(samples[0]);
  ticket.prs[0].diff += "x".repeat(150000);
  await assert.rejects(
    resolveTicket({}, ticket, undefined, async () => ({
      quotes: [{ index: 0, text: "made up" }],
    })),
    /Unverifiable/,
  );
});

test("case batches map 23 local indices to original requirements and bound large UI history", async () => {
  const requirements = Array.from({ length: 23 }, (_, i) => "Check " + i);
  const history = Array.from({ length: 8 }, () => ({
    snapshot: "中文".repeat(5000),
    steps: [{ op: "click" }],
  }));
  let count = 0;
  const cases = await writeCases(
    { promptBytes: 32000 },
    requirements,
    history,
    undefined,
    async (p, i, data) => {
      count++;
      assert.ok(fits(p, i, data));
      assert.equal(data.history.length, 8);
      assert.ok(data.history.at(-1).snapshot.length > 1000);
      return {
        cases: data.requirements.map((title, n) => ({ title, covers: [n] })),
      };
    },
  );
  assert.equal(count, 5);
  assert.deepEqual(
    cases.map((c) => c.title.split("] ")[1]),
    requirements,
  );
  assert.deepEqual(
    cases.flatMap((c) => c.covers),
    requirements.map((_, i) => i),
  );
  assert.equal(history[0].snapshot.length, 10000);
  await assert.rejects(
    writeCases({}, requirements, [], undefined, async () => ({
      cases: [{ covers: [5] }],
    })),
    /Invalid requirement/,
  );
});

test("a verified comment replaces a clause only without linked PRs, including batched evidence", async () => {
  const { ticket, plan } = fixture(samples[0]);
  const prs = ticket.prs;
  ticket.prs = [];
  const update = plan.superseded[0];
  delete update.link;
  delete update.added;
  for (const batched of [false, true]) {
    if (batched)
      ticket.comments.push({ id: 99, text: "unrelated ".repeat(20000) });
    const result = await resolveTicket(
      {},
      ticket,
      undefined,
      async (_provider, instruction, data) => {
        if (data.parts)
          return {
            quotes: data.parts.flatMap((part, index) =>
              part.id === 3 ? [{ index, text: part.text }] : [],
            ),
          };
        assert.match(instruction, /no linked PRs/);
        assert.match(instruction, /latest clear update/);
        assert.equal((data.excerpts ?? data.comments)[0].text, update.quote);
        return plan;
      },
    );
    assert.equal(validateResolution(ticket, result), plan);
  }
  for (const field of ["quote", "original", "commentId", "link", "added"]) {
    const invalid = structuredClone(plan);
    invalid.superseded[0][field] = "invented";
    assert.throws(() => validateResolution(ticket, invalid));
  }
  ticket.prs = prs;
  assert.throws(() => validateResolution(ticket, plan));
});
