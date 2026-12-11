export function environment(state) {
  if (state === "Ready to Test") return "DEV";
  if (state === "Ready to Test QA/UAT") return "TEST";
  throw Error("Ticket is no longer ready to test");
}
const field = "Microsoft.VSTS.Common.AcceptanceCriteria";
const esc = encodeURIComponent;
function secret(key) {
  if (!process.env[key]) throw Error("Missing " + key);
  return process.env[key];
}
async function request(url, headers, body) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(30000),
    redirect: "error",
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const error = Error(
      new URL(url).hostname + " returned HTTP " + response.status,
    );
    error.status = response.status;
    throw error;
  }
  return response;
}
async function ado(app, path, body, version = "7.1") {
  const url =
    "https://dev.azure.com/" +
    esc(app.organization) +
    "/" +
    esc(app.project) +
    "/_apis/" +
    path;
  return (
    await request(
      url + (path.includes("?") ? "&" : "?") + "api-version=" + version,
      {
        Authorization:
          "Basic " + Buffer.from(":" + secret("ADO_PAT")).toString("base64"),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
    )
  ).json();
}
export async function lookup(app, id) {
  const { rev, fields } = await ado(
    app,
    "wit/workitems/" +
      id +
      "?fields=System.Title,System.State,System.TeamProject",
  );
  if (fields["System.TeamProject"]?.toLowerCase() !== app.project.toLowerCase())
    throw Error("Ticket belongs to another project. Check the workstream.");
  return {
    id,
    rev,
    title: fields["System.Title"],
    state: fields["System.State"],
  };
}
export async function list(app) {
  const area = app.area
    ? " AND [System.AreaPath] UNDER '" + app.area.replaceAll("'", "''") + "'"
    : "";
  const query =
    "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.State] IN ('Ready to Test','Ready to Test QA/UAT')" +
    area +
    " ORDER BY [System.ChangedDate] DESC";
  const { workItems } = await ado(app, "wit/wiql", { query });
  const items = [];
  for (let i = 0; i < workItems.length; i += 200) {
    const ids = workItems.slice(i, i + 200).map((w) => w.id);
    const { value } = await ado(app, "wit/workitemsbatch", {
      ids,
      fields: ["System.Title", "System.State", "System.Rev"],
    });
    for (const { id, rev, fields: f } of value)
      items.push({
        id,
        rev,
        title: f["System.Title"],
        state: f["System.State"],
      });
  }
  return items;
}
const artifactPattern = /^vstfs:\/\/\/GitHub\/PullRequest\/([^/]+)\/(\d+)$/i;
const repoPattern = /^[\w.-]+\/[\w.-]+$/;
export function pullRequest(app, url) {
  const decoded = decodeURIComponent(url);
  const direct = decoded.match(
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i,
  );
  if (direct) return direct[1] + "/pull/" + direct[2];
  const artifact = decoded.match(artifactPattern);
  if (artifact) {
    const repo = app.repositories?.[artifact[1]];
    if (!repo || !repoPattern.test(repo))
      throw Error(
        "Map GitHub repository ID " + artifact[1] + " in config.json",
      );
    return repo + "/pull/" + artifact[2];
  }
  if (/PullRequest/i.test(decoded)) throw Error("Unresolved PR " + url);
}
function github(link, accept) {
  return request(
    "https://api.github.com/repos/" + link.replace("/pull/", "/pulls/"),
    {
      Authorization: "Bearer " + secret("GITHUB_TOKEN"),
      Accept: accept,
    },
  );
}

// An ADO artifact gives us a repository key and PR number. Numbers alone
// are local to each repo, and a 404 can also mean insufficient access.
export async function linkedPullRequests(app, item, relations) {
  const links = new Set();
  const mapped = new Set();
  const unresolved = new Map();
  const repos = app.repositories ?? {};
  for (const { url } of relations) {
    const match = decodeURIComponent(url).match(artifactPattern);
    if (match && !Object.hasOwn(repos, match[1])) {
      const [, key, number] = match;
      if (!unresolved.has(number)) unresolved.set(number, new Set());
      unresolved.get(number).add(key);
    } else {
      const link = pullRequest(app, url);
      if (link) links.add(link);
      if (match && link) mapped.add(link.toLowerCase());
    }
  }
  if (!unresolved.size) return [...links];
  const aliases = new Map();
  for (const [name, repo] of Object.entries(repos)) {
    if (typeof repo !== "string" || !repoPattern.test(repo))
      throw Error("Invalid repository for " + name + ". Use owner/repo.");
    aliases.set(repo.toLowerCase(), repo);
  }
  const reference = new RegExp("\\bAB#" + item.id + "\\b", "i");
  for (const [number, keys] of unresolved) {
    const matches = [];
    const candidates = [...aliases.values()];
    for (let i = 0; i < candidates.length; i += 4) {
      const batch = await Promise.all(
        candidates.slice(i, i + 4).map(async (repo) => {
          const link = repo + "/pull/" + number;
          if (mapped.has(link.toLowerCase())) return;
          let response;
          try {
            response = await github(link, "application/vnd.github+json");
          } catch (error) {
            if (error.status === 404) return;
            throw error;
          }
          const pr = await response.json();
          if (reference.test(pr.body ?? "") || reference.test(pr.title ?? ""))
            return link;
        }),
      );
      matches.push(...batch.filter(Boolean));
    }
    if (matches.length !== keys.size) {
      throw Error(
        "Cannot confirm GitHub PR #" +
          number +
          " for AB#" +
          item.id +
          ". Found " +
          matches.length +
          " matching PRs for " +
          keys.size +
          " links. Check repository access and PR references, or map the ADO key(s) " +
          [...keys].join(", ") +
          ' to "owner/repo" in repositories. No ADO settings lookup needed.',
      );
    }
    for (const link of matches) links.add(link);
  }
  return [...links];
}
export async function readTicket(app, item) {
  const path = "wit/workitems/" + item.id;
  const {
    fields: f,
    relations = [],
    rev,
  } = await ado(app, path + "?$expand=relations");
  if (f["System.State"] !== item.state || rev !== item.rev)
    throw Error("Ticket changed. Sync before running again.");
  const comments = [];
  let token = "";
  do {
    const page = await ado(
      app,
      path + "/comments?$top=100&continuationToken=" + esc(token),
      null,
      "7.1-preview.4",
    );
    for (const c of page.comments)
      if (!c.isDeleted && !c.text.includes("[Testlane #"))
        comments.push({ id: c.id, text: c.text });
    token = page.continuationToken;
  } while (token);
  const prs = [];
  for (const link of await linkedPullRequests(app, item, relations)) {
    const diff = await (
      await github(link, "application/vnd.github.diff")
    ).text();
    if (!diff.includes("diff --git")) throw Error("No usable diff for " + link);
    prs.push({ link, diff });
  }
  return {
    title: item.title,
    description: f["System.Description"] || "",
    criteria: f[app.criteriaField || field] || "",
    comments,
    prs,
  };
}
export async function publish(app, item, text) {
  const path = "wit/workitems/" + item.id;
  const current = await ado(app, path);
  if (current.rev !== item.rev || current.fields["System.State"] !== item.state)
    throw Error("Ticket changed during run. Verdict withheld.");
  await ado(app, path + "/comments", { text }, "7.1-preview.4");
  return (await ado(app, path)).rev;
}
