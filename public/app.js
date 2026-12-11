const $ = (q) => document.querySelector(q);
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const key = (i) => i.app + "-" + i.id;
const duration = (ms) =>
  Math.floor(ms / 60000) + "m " + Math.floor((ms / 1000) % 60) + "s";
const status = (r) => (!r ? "pending" : r.end ? r.verdict : "running");
const badge = (r) =>
  `<span class="badge ${status(r)}"><i></i>${esc(r && !r.end ? r.stage : status(r))}</span>`;
let data,
  view = "queue",
  filter = "",
  shown = "",
  rows = [];
const app = (i) => data.apps.find((a) => a.id === i.app) || { name: i.app };
function render() {
  const { items, runs, apps, demo } = data;
  $("#mode").textContent = demo ? "●  Local demo" : "●  Azure DevOps";
  $("#sync").textContent = data.syncing
    ? "Syncing…"
    : data.synced
      ? "Last sync " +
        new Date(data.synced).toLocaleTimeString() +
        " · " +
        apps.length +
        " workstreams"
      : "Waiting for sync";
  $("#error").hidden = !data.error;
  $("#error").textContent = data.error || "";
  if (!$("#apps").options.length)
    $("#apps").innerHTML =
      '<option value="">All workstreams</option>' +
      apps
        .map((a) => `<option value="${a.id}">${esc(a.name)}</option>`)
        .join("");
  $("#single").disabled = false;
  const queue = items.map((i) => {
    const r = runs.find((r) => r.key === key(i));
    return [
      i,
      r?.end && r.item.rev !== i.rev && r.postRev !== i.rev ? undefined : r,
    ];
  });
  const pending = queue.filter(([, r]) => !r).length;
  $("#run").disabled = !pending || !!data.error;
  $("#run").hidden = view !== "queue";
  $("#run").textContent = "▶  Run pending (" + pending + ")";
  $("#run").title = "Run all pending tickets across all workstreams";
  const all = (view === "queue" ? queue : runs.map((r) => [r.item, r])).filter(
    ([i]) =>
      (!$("#apps").value || $("#apps").value === i.app) &&
      (!$("#env").value || $("#env").value === i.env) &&
      (i.title + " #" + i.id)
        .toLowerCase()
        .includes($("input").value.toLowerCase()),
  );
  $("#stats").innerHTML = Object.entries({
    pending: "Pending",
    running: "In progress",
    pass: "Passed",
    fail: "Failed",
    inconclusive: "Inconclusive",
  })
    .map(
      ([k, label]) =>
        `<button data-filter="${k}" class="${filter === k ? "active" : ""}"><i class="${k}"></i>${label}<strong>${all.filter(([, r]) => status(r) === k).length}</strong></button>`,
    )
    .join("");
  rows = all.filter(([, r]) => !filter || status(r) === filter);
  $("tbody").innerHTML =
    rows
      .map(
        ([i, r], n) =>
          `<tr data-row="${n}"><td><small>#${i.id} · ${view === "queue" ? esc(i.state) : (r.manual ? "Single run · " : "") + new Date(r.queued).toLocaleString()}</small>${esc(i.title)}</td><td>${esc(app(i).name)}</td><td><span class="target ${i.env}">${i.env}</span></td><td>${badge(r)}${r?.postError ? "<small>Post failed</small>" : ""}</td><td>${r?.start ? duration((r.end || Date.now()) - r.start) : "—"}</td><td>${r ? "<button>Details ›</button>" : `<button data-post="run/${key(i)}">Run</button>`}</td></tr>`,
      )
      .join("") || '<tr><td colspan="6">No matching tickets</td></tr>';
}
function details(id) {
  const r = data.runs.find((r) => r.id === id);
  if (!r) return;
  shown = id;
  const i = r.item;
  const file = (f) => "/files/" + id + "/" + encodeURI(f);
  $("article").innerHTML =
    `<small>#${i.id} · ${esc(app(i).name)} · ${i.env} · ${esc(app(i).provider)}</small>
    <h2>${esc(i.title)}</h2>${r.manual ? `<p>Single run · ADO state: ${esc(i.state)}</p>` : ""}${badge(r)} &nbsp; Queued for ${duration((r.start || Date.now()) - r.queued)}
    <p>${esc(data.demo ? "Local sample · ADO posting disabled" : r.postEnabled === false ? "ADO posting disabled" : r.postError ? "ADO post failed — " + r.postError : r.posted ? "Posted to ADO" : "Awaiting report")}</p>
    ${r.requirements ? `<h3>Effective requirements</h3>${r.requirements.map(esc).join("<br>")}` : ""}
    ${(r.superseded || []).map((s) => `<h3>Superseded requirement</h3><del>${esc(s.original)}</del><p>Comment #${esc(s.commentId)} · ${esc(s.quote)}</p>${s.link ? `${esc(s.link)}<pre>+ ${esc(s.added)}</pre>` : "<small>Comment update · No linked PRs</small>"}`).join("")}
    ${r.note ? `<h3>Findings</h3><pre>${esc(r.note)}</pre>` : ""}
    ${(r.results || []).map((t) => `<h3>${esc(t.status)} · ${esc(t.title)}</h3>${r.files?.includes(t.video) ? `<video controls preload="metadata" src="${file(t.video)}"></video>` : ""}`).join("")}
    ${r.files ? `<h3>Evidence & exports</h3>${r.files.map((f) => `<a href="${file(f)}" download>${esc(f.split("/").pop())}</a>`).join("")}` : ""}
    ${r.end && !r.manual && view === "queue" ? `<p><button data-post="run/${r.key}">Run again</button></p>` : ""}`;
  if (!$("dialog").open) $("dialog").showModal();
}
async function refresh() {
  try {
    const active =
      $("dialog").open && !data?.runs.find((r) => r.id === shown)?.end;
    data = await (await fetch("/state")).json();
    render();
    if (active) details(shown);
  } catch {
    $("#sync").textContent = "Disconnected · retrying…";
  }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button")?.dataset;
  if (b?.post) {
    $("dialog").close();
    const res = await fetch("/" + b.post, {
      method: "POST",
      headers: { "x-testlane": "1" },
    });
    if (!res.ok)
      alert("Unable to start. Sync tickets and check the connection.");
    return refresh();
  }
  if (b?.view) {
    view = b.view;
    filter = "";
    $("nav .active").classList.remove("active");
    e.target.classList.add("active");
    $("h1").textContent = e.target.textContent;
    render();
  }
  if (b?.filter) {
    filter = filter === b.filter ? "" : b.filter;
    render();
  }
  const tr = e.target.closest("[data-row]");
  if (tr) details(rows[tr.dataset.row][1]?.id);
});
document.addEventListener("input", render);
refresh();
setInterval(refresh, 2000);

const one = $("#one"),
  manual = $("#manual"),
  fields = one.elements;
const warning = $("#one [role=alert]");
$("#single").onclick = () => {
  one.reset();
  warning.hidden = true;
  fields.workstream.replaceChildren(
    ...data.apps.map((a) => new Option(a.name, a.id)),
  );
  if ($("#apps").value) fields.workstream.value = $("#apps").value;
  fields.target.value = $("#env").value || "DEV";
  fields.post.disabled = data.demo;
  $("#hint").textContent = data.demo
    ? "Try Storefront #1900, an Active ticket outside the queue. Demo runs never post to ADO."
    : "Run a ticket in any state from the selected project. The target overrides normal routing. The ticket’s state stays unchanged.";
  manual.showModal();
};
$("#cancel").onclick = () => manual.close();
one.onsubmit = async (e) => {
  e.preventDefault();
  const submit = $("#one [type=submit]");
  warning.hidden = true;
  submit.disabled = true;
  $("#cancel").disabled = true;
  manual.oncancel = (e) => e.preventDefault();
  submit.textContent = "Looking up ticket…";
  try {
    const res = await fetch(
      "/single/" +
        fields.workstream.value +
        "/" +
        fields.ticket.value +
        "/" +
        fields.target.value,
      {
        method: "POST",
        headers: {
          "x-testlane": "1",
          "x-post-verdict": fields.post.checked ? "1" : "0",
        },
      },
    );
    const id = await res.text();
    if (!res.ok) throw Error(id || "Unable to start this run.");
    manual.close();
    await refresh();
    details(id);
  } catch (err) {
    warning.textContent = err.message;
    warning.hidden = false;
  } finally {
    submit.disabled = false;
    $("#cancel").disabled = false;
    manual.oncancel = null;
    submit.textContent = "Run ticket";
  }
};
