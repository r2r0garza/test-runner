import childProcess from "node:child_process";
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
function ghFailure(error, stderr, link) {
  if (error.code === "ENOENT")
    return Error(
      "GitHub CLI not found. Install gh and restart Testlane with gh on PATH.",
    );
  if (error.killed)
    return Error("gh timed out reading " + link + " after 30 seconds.");
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return Error("GitHub response exceeds 32 MiB for " + link);
  const status = Number(stderr?.match(/HTTP(?:\/[\d.]+)?\s+(\d{3})\b/i)?.[1]);
  if (
    error.code === 4 ||
    status === 401 ||
    /gh auth login|not logged in/i.test(stderr)
  )
    return Error(
      "GitHub CLI needs authentication. Run gh auth login --hostname github.com as the Testlane user.",
    );
  if (status === 403 || status === 404)
    return Object.assign(
      Error(
        "gh returned HTTP " +
          status +
          " for " +
          link +
          ". Check repository access with gh auth status.",
      ),
      { status },
    );
  return Error(
    "gh failed reading " +
      link +
      " (" +
      (status ? "HTTP " + status : "exit " + error.code) +
      "). Check gh auth status and connectivity.",
  );
}
function githubMode(app) {
  return app.githubAuth ?? (process.env.GITHUB_TOKEN ? "token" : "gh");
}
function github(app, link, accept) {
  return githubApi(
    app,
    "repos/" + link.replace(/\/pull\/(\d+)$/, "/pulls/$1"),
    accept,
  );
}
async function githubApi(
  app,
  endpoint,
  accept = "application/vnd.github+json",
) {
  const mode = githubMode(app);
  if (mode === "token")
    return request("https://api.github.com/" + endpoint, {
      Authorization: "Bearer " + secret("GITHUB_TOKEN"),
      Accept: accept,
    });
  if (mode !== "gh")
    throw Error("Set githubAuth to gh or token in the workstream.");
  // Use the saved CLI login, even when the server has credentials for another app.
  const env = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
  };
  for (const name of Object.keys(env))
    if (
      /^(ADO_PAT|GITHUB_TOKEN|GH_TOKEN|GH_DEBUG|OPENAI_API_KEY|ANTHROPIC_API_KEY|COMPATIBLE_API_KEY|COPILOT_GITHUB_TOKEN)$/i.test(
        name,
      )
    )
      delete env[name];
  const args = [
    "api",
    "--hostname",
    "github.com",
    "--method",
    "GET",
    "--header",
    "Accept: " + accept,
    endpoint,
  ];
  return new Promise((resolve, reject) => {
    childProcess.execFile(
      "gh",
      args,
      { env, windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) return reject(ghFailure(error, stderr, endpoint));
        resolve(new Response(stdout));
      },
    );
  });
}

async function repositoryVisibility(app, repo) {
  try {
    const response = await githubApi(app, "repos/" + repo);
    const metadata = await response.json();
    return (
      "repository readable (" +
      (metadata.full_name || repo) +
      "). Check the PR number, base repo and pull request permissions"
    );
  } catch (error) {
    if (error.status === 404)
      return "repository also returned 404. Compare the PR URL's owner/repo with config.json and check the GitHub account and organization access";
    return "repository check failed: " + error.message;
  }
}

export async function githubIdentity(app) {
  const mode = githubMode(app);
  const user = await (await githubApi(app, "user")).json();
  if (!user.login) throw Error("GitHub did not return a login");
  return { mode, login: user.login };
}
// An ADO artifact gives us a repository key and PR number. Numbers alone
// are local to each repo, and a 404 can also mean insufficient access.
export async function linkedPullRequests(
  app,
  item,
  relations,
  { verifyDirect = false } = {},
) {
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
  if (verifyDirect)
    for (const link of links) {
      try {
        await github(app, link, "application/vnd.github+json");
      } catch (error) {
        if (error.status !== 404) throw error;
        const repo = link.split("/").slice(0, 2).join("/");
        throw Error(
          link + " returned 404. " + (await repositoryVisibility(app, repo)),
        );
      }
    }
  if (!unresolved.size) return [...links];
  const aliases = new Map();
  for (const [name, repo] of Object.entries(repos)) {
    if (typeof repo !== "string" || !repoPattern.test(repo))
      throw Error("Invalid repository for " + name + ". Use owner/repo.");
    aliases.set(repo.toLowerCase(), repo);
  }
  const reports = [];
  const reference = new RegExp(
    "(?:^|[^a-z0-9])AB[ \\t]*#[ \\t]*" + item.id + "(?![0-9])",
    "i",
  );
  const mentions = (value) =>
    reference.test(
      (value ?? "")
        .normalize("NFKC")
        .replace(/[\u200B-\u200F\u2060\uFEFF]/g, ""),
    );
  for (const [number, keys] of unresolved) {
    const checks = [];
    const candidates = [...aliases.values()];
    for (let i = 0; i < candidates.length; i += 4) {
      const batch = await Promise.all(
        candidates.slice(i, i + 4).map(async (repo) => {
          const link = repo + "/pull/" + number;
          if (mapped.has(link.toLowerCase()))
            return { repo, status: "already mapped" };
          let response;
          try {
            response = await github(app, link, "application/vnd.github+json");
          } catch (error) {
            if (error.status === 404)
              return { repo, status: "404", missing: true };
            throw error;
          }
          const pr = await response.json();
          if (mentions(pr.title)) return { repo, status: "title match", link };
          if (mentions(pr.body))
            return { repo, status: "description match", link };
          return {
            repo,
            status: "no matching reference in title or description",
          };
        }),
      );
      checks.push(...batch);
    }
    const matches = checks.filter((c) => c.link);
    const confirmed = matches.length === keys.size;
    if (confirmed) for (const { link } of matches) links.add(link);
    reports.push({ confirmed, number, keys, checks });
  }
  if (reports.some((r) => !r.confirmed)) {
    // Only probe failed lookups. Multiple PRs often share one repo.
    const missing = new Set(
      reports
        .filter((r) => !r.confirmed)
        .flatMap((r) => r.checks.filter((c) => c.missing).map((c) => c.repo)),
    );
    const diagnostics = [];
    for (const repo of missing)
      diagnostics.push(repo + " — " + (await repositoryVisibility(app, repo)));
    const summary = reports.map(({ number, confirmed, keys, checks }) => {
      const result = confirmed
        ? "matched"
        : "unresolved (ADO key " + [...keys].join(", ") + ")";
      const detail =
        checks.map((c) => c.repo + " " + c.status).join("; ") ||
        "no repositories configured for this workstream";
      return "#" + number + " " + result + " — " + detail;
    });
    throw Error(
      "Cannot confirm all linked PRs for AB#" +
        item.id +
        (missing.size
          ? " Run check-links.js to verify the account. "
          : " Check the workstream or map each unresolved key to owner/repo. ") +
        [...summary, ...diagnostics].join("\n"),
    );
  }
  return [...links];
}
export async function inspectLinks(app, id) {
  const { relations = [] } = await ado(
    app,
    "wit/workitems/" + id + "?$expand=relations",
  );
  return linkedPullRequests(app, { id }, relations, { verifyDirect: true });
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
        comments.push({ id: c.id, text: c.text, createdDate: c.createdDate });
    token = page.continuationToken;
  } while (token);
  comments.sort(
    (a, b) =>
      Date.parse(a.createdDate) - Date.parse(b.createdDate) || a.id - b.id,
  );
  const prs = [];
  for (const link of await linkedPullRequests(app, item, relations)) {
    const diff = await (
      await github(app, link, "application/vnd.github.diff")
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
