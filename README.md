# Testlane

A single-host QA queue for Azure DevOps Services and GitHub.com. Runs on macOS or Linux with Node 24 and Chromium. No Docker, external database, or build step.

## Try it locally

```sh
npm ci
npx playwright install chromium
npm start
```

Open [the dashboard](http://127.0.0.1:4317). Without config.json it uses six sample tickets and a scripted planner. Run pending executes real Chromium specs. Ticket 1839 deliberately fails. Ticket 1842 shows why a shipping requirement changed. Select a status to filter and select it again to clear. Run pending applies to **all** workstreams. Select an individual Run button to test one ticket.

Run `npm test` for unit and mocked integration checks. Run `npm run test:browser` for the isolated dashboard test on port 4399. Set DEMO=1 to force local samples even when configured.

## Run one ticket by ID

Select **Run by ticket ID**, enter the numeric ID and choose the workstream and DEV or TEST. Try Storefront #1900 in demo mode. In live mode the lookup uses the configured ADO project name and bypasses the usual area and state filters. It leaves the ticket state unchanged. The selected environment controls both the URL and the saved session.

**Post verdict to ADO** starts unchecked every time. With it off, this run writes no ADO comment. The browser still interacts with the target app. Results open immediately and remain under **Run history** as a single run. This does not replace a normal queue result or pause automatic testing of ready tickets.

## Connect a workstream

1. Copy config.example.json to config.json. Give each app a permanent unique ID, ADO organization name, project, area path and two full starting URLs. Use disjoint areas since each query includes child paths. Omit area only for a whole project. Override criteriaField for custom acceptance criteria. Add an origins array of exact additional origins for required APIs, CDNs or SSO. Include the scheme and port, without trailing slashes.
2. Set ADO_PAT with work item read/write in a local .env file. Install GitHub CLI and run `gh auth login --hostname github.com` as the same user who runs Testlane. Verify with `gh auth status --hostname github.com`. Do not commit credentials. Direct GitHub PR hyperlinks work as-is. For native links, list the workstream’s GitHub repositories under friendly names as shown in config.example.json. Azure Repos PRs are unsupported.
3. Select a provider below. Make sure your team approves sending ticket contents, comments, source diffs and UI snapshots to that provider. Use dedicated, low-privilege test identities and disposable data. Exploration and replay can both change the app. Origin limits and constrained actions do not guarantee harmless clicks.
4. Save a session for each target with the commands below. Sign in manually in each window and press Enter in the terminal. Repeat when sessions expire. Cookies, local storage and IndexedDB are saved. Apps relying on sessionStorage need a custom login flow. For public sites set session to false on that app.
5. Restart the server with npm start. Check the selected tickets before the first live run. **Every normal live queue run attempts an automatic ADO comment**, including inconclusive outcomes. A changed ADO revision or state blocks publication. Check the run details for errors before rerunning. Comments contain a run ID, environment, verdict, counts and failed titles. Recordings stay on disk.

```sh
npm run login -- store DEV
npm run login -- store TEST
```

The example starts with manual runs. Set autoRun to true to enqueue tickets on sync, including startup. Set pollSeconds to 60 for recurring sync. Zero disables polling. The queue tracks ADO revisions including the revision after posting, so an unchanged ticket is skipped. Use Run again for new commits without a ticket revision change. The default concurrency is two apps with one ticket at a time per app. Set concurrency at the top level to adjust.

## AI configuration

Set provider globally or per app. Authenticate local CLIs before starting. Use only trusted CLI configurations without privileged extensions. Each round receives the relevant session history.

| type | Configuration |
| --- | --- |
| codex | Uses codex exec with stdin. The installed CLI uses -p for profiles. |
| claude | Uses claude -p with tools disabled. |
| copilot | Pipes the prompt over standard input to avoid command-line length limits. Copilot authentication is separate from the GitHub PR reader. |
| anthropic | Set model and ANTHROPIC_API_KEY. |
| openai | Set a Chat Completions model and OPENAI_API_KEY. |
| compatible | Set model and baseURL including /v1 without a trailing slash. Optionally set COMPATIBLE_API_KEY. |

Use keyEnv to select a different API key variable. Example for a local endpoint:

```json
{"type":"compatible","baseURL":"http://127.0.0.1:8080/v1","model":"your-model"}
```

## What a result means

- Ready to Test targets DEV. Ready to Test QA/UAT targets TEST.
- The model extracts effective requirements and cites superseded clauses. For a ticket with no linked PRs, the latest clear comment updating each clause takes precedence over the original wording. Comments are ordered by creation date, with ID as a fallback. For linked PRs, each override still requires an agreeing comment and an added diff line. A failed PR lookup never activates the comment-only rule. The engine checks exact quotes against the cleaned ADO text and comments, and against unmodified added diff lines. Semantic agreement and completeness depend on the model. Review the evidence before using a verdict for release decisions.
- The browser explores from the configured URL using accessibility snapshots. It supports clicks, fills, selections, checks and visibility or text assertions. It cannot reliably test canvas-only UI, complex multi-tab flows or external side effects. A separate context replays each generated case from the saved state.
- Pass requires all generated checks to pass with video. Assertion failures produce fail. Missing evidence, unsupported actions, unresolved conflicts and execution problems can produce inconclusive. The active worker has an 18-minute cap. Reporting may take another 90 seconds. The 15-minute target excludes queue time. Budget limits are eight exploration rounds, 90 seconds per model request, 108,000 UTF-8 bytes per prompt, 60 tests and 45 seconds per test.
- Artifacts live under .local/live/<run-id> or .local/demo/<run-id>. The spec, actions.js and playwright.config.js can be replayed together with the same session and installed dependencies. cases.yaml is an intermediate format containing work item, target, effective requirements and cases with zero-based coverage indices, actions and assertions. Adapt it to your ADO importer. There is no direct Test Plans upload.
- The dashboard binds to loopback and has no user accounts. Keep it private. For a shared deployment add authenticated access and protect artifacts. State, sessions, videos and snapshots can contain sensitive data. There is no automatic retention cleanup. Use one server process per state directory. If interrupted, check ADO before retrying.


## Large tickets

Use the same ticket ID and workflow for large tickets. Small tickets go directly to requirement resolution. When the evidence is too large, Testlane keeps smaller fields (prioritizing ACs) and sends the remaining sources in batches. It checks selected excerpts against their source, combines them for one conflict decision, then verifies overrides against the original ticket. The full fetched evidence stays in ticket.raw.json. Models can miss details during excerpt selection. Compare requirements.json with the original ACs for sensitive tickets.

During exploration older snapshots may be shortened to preserve the current screen and action history. Test generation uses groups of five requirements with coverage mapped back to the full list. Up to two model calls run simultaneously per ticket. Large runs may use more calls and tokens. The 18-minute limit remains in place. Evidence and Codify progress show batch numbers. Unverifiable quotes, oversized combined excerpts or missing test coverage yield an inconclusive result.

If a provider has a smaller context window, set promptBytes in its provider object to a value between 16000 and 108000. This is a byte limit on the serialized prompt, not a model token limit.

## Reading ADO evidence

New runs save two files under Evidence & exports. The original fetched fields and diffs are in ticket.raw.json, which keeps the previous string-based format. In ticket.json, description, criteria, each comment's text and each PR's diff are arrays of lines for reading. Join each array with a newline to restore its text.

The engine converts ADO rich text to plain text before budgeting or sending it to a model. It retains paragraph breaks, list numbering, links, image labels and table text. Inline images are represented by labels only. AI prompts use labeled sections with real line breaks. GitHub diffs remain source code, including any HTML in the code. Old run files are unchanged.


## GitHub authentication

Set `"githubAuth": "gh"` on each app to use the saved GitHub CLI login. Both PR discovery and diff downloads use `gh api` against github.com. Testlane never requests the stored token. In this mode the gh subprocess ignores GITHUB_TOKEN and GH_TOKEN. Restart Testlane after changing configuration or PATH.

For existing configurations with no githubAuth, Testlane uses GITHUB_TOKEN if set and otherwise uses gh. Set `"githubAuth": "token"` to explicitly require the original token-based API client. There is no automatic switch between identities on failure. Demo mode uses neither.

## GitHub repository matching

For example, set the following on an app in config.json.

```json
"repositories": {
  "frontend": "owner/fe-repo",
  "backend": "owner/be-repo"
}
```

Testlane reads the PR number from the ADO relation and checks that number in each configured GitHub repository. A matching AB#123 reference in the PR description or title identifies a candidate for ticket 123. Make sure the selected GitHub account can read pull requests in all configured repositories. Missing or ambiguous matches leave the run inconclusive. Testlane never chooses a repo based on a PR number alone.

If the PR lacks a reference, check which repo owns the linked PR. Findings shows the ADO key from the ticket itself. Replace the friendly key for that repo with the displayed key to pin the mapping. Explicit keys and direct GitHub PR hyperlinks skip discovery. Testlane does not require access to ADO organization settings.


### Check PR links without running a test

Run this in the project folder, replacing store with your app ID and 12345 with the work item ID.

```powershell
node --env-file-if-exists=.env check-links.js store 12345
```

The check reads ADO links and looks up PR metadata for repository aliases. It lists resolved links or reports matching results by PR number and repository. The diagnostic checks metadata access even for direct URLs and explicitly mapped links. This does not fetch diffs, call an AI provider, launch the browser or post a verdict. A 404 can indicate a missing PR or insufficient access. A title mismatch means the PR was readable but its title and description did not contain the requested ticket reference.


To compare the selected workstream with a PR you can open in the browser, add its full URL as the last argument.

```powershell
node --env-file-if-exists=.env check-links.js store 12345 "https://github.com/OWNER/REPO/pull/1234"
```

Check the printed GitHub login and repository locally. If the browser repo is missing, add the exact OWNER/REPO from the URL under the selected app's repositories. If the repository also returns 404, verify that the active CLI account has access to that private repository and any required organization SSO authorization. If the repository is readable but the PR returns 404, verify the PR number in the base repository and pull request read permissions. Mapping the ADO key manually cannot fix an access failure.
