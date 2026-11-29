// The repository's own supply chain: what its CI runs, what keeps that up to date, and where a vulnerability is
// reported. Runs in the published repository and in the tree it is published from.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const workflows = join(root, ".github", "workflows");
const read = (...p) => readFileSync(join(root, ...p), "utf8");

test("every action a workflow uses is pinned to a full commit SHA, so a moved tag cannot change what runs", () => {
  const files = readdirSync(workflows).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.length > 0);
  let seen = 0;
  for (const f of files)
    for (const line of read(".github", "workflows", f).split("\n")) {
      const m = /^\s*-?\s*uses:\s*(\S+)/.exec(line);
      if (!m) continue;
      seen++;
      assert.match(m[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${f}: ${line.trim()}`);
    }
  assert.ok(seen > 0, "no uses: line was read, so nothing was checked");
});

test("npm ci runs no package's install scripts", () => {
  let seen = 0;
  for (const f of readdirSync(workflows))
    for (const line of read(".github", "workflows", f).split("\n"))
      if (/\bnpm ci\b/.test(line)) {
        seen++;
        assert.match(line, /--ignore-scripts/, `${f}: ${line.trim()}`);
      }
  assert.ok(seen > 0);
});

test("Dependabot watches the workflow actions and the channel's npm packages", () => {
  const file = join(root, ".github", "dependabot.yml");
  assert.ok(existsSync(file), ".github/dependabot.yml");
  const text = readFileSync(file, "utf8");
  assert.match(text, /package-ecosystem:\s*"?github-actions"?/);
  assert.match(text, /package-ecosystem:\s*"?npm"?[\s\S]*?directory:\s*"?\/channel"?/);
});

test("Dependabot here raises alerts but opens no pull requests: this repository is published, and updates land at the source", () => {
  const text = readFileSync(join(root, ".github", "dependabot.yml"), "utf8");
  const entries = text.split(/\n\s*-\s*package-ecosystem:/).slice(1);
  assert.ok(entries.length >= 2, "both entries were read");
  for (const e of entries) assert.match(e, /\n\s+open-pull-requests-limit:\s*0\s*(\n|$)/, e.split("\n")[0]);
});

test("SECURITY.md offers GitHub's private vulnerability reporting as well as the email address", () => {
  const text = read("SECURITY.md");
  assert.match(text, /security@runners\.io/);
  assert.match(text, /https:\/\/github\.com\/runners-io\/claude-plugin\/security\/advisories\/new/);
});

test(".gitignore keeps local and packed files out", () => {
  const lines = new Set(
    read(".gitignore")
      .split("\n")
      .map((l) => l.trim()),
  );
  for (const entry of ["node_modules/", ".env*", ".DS_Store", "*.tgz", ".claude/settings.local.json", "coverage/"])
    assert.ok(lines.has(entry), entry);
});

// The workflow runs nothing of a fork's: the check runs for pushes, a person's dispatch, and pull requests from a
// branch of this repository. A fork's pull request fails the check before anything is checked out, and never skips
// it: a ruleset requires this check by name, and GitHub counts a skipped required check as passing.
const ciText = () => readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
const FORK =
  "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository";

/** The check job's header (up to `steps:`) and its steps, each step's text from its `- ` line. */
function checkJob() {
  const ci = ciText();
  const job = /\n {2}check:\n([\s\S]*?)\n {4}steps:\n([\s\S]*?)(?=\n {2}\S|$)/.exec(ci);
  assert.ok(job, "the check job");
  const steps = job[2].split(/\n(?= {6}- )/).filter((s) => s.trim());
  assert.ok(steps.length > 3, "its steps were read");
  return { header: job[1], steps };
}

// The check runs on a runners.io runner. That is safe only because nothing of a fork's runs here: the refusal below is
// the job's first step, and the repository asks a maintainer to approve every outside contributor's run.
test("the check runs on a runners.io runner, and the workflow says why that is safe", () => {
  const { header } = checkJob();
  assert.match(`\n${header}\n`, /\n {4}runs-on: runnersio-2vcpu-ubuntu-2404\n/);
  const ci = ciText();
  assert.doesNotMatch(ci, /GitHub-hosted runner, never one of our own/, "the old comment says the opposite");
  assert.match(ci, /^# .*runners\.io runner/m, "the file's own comment says where it runs");
  assert.match(ci, /approv/i, "and names the approval that outside contributors' runs need");
  assert.doesNotMatch(
    ci,
    new RegExp(["self", "hosted"].join("-")),
    "never a runner of the repository's own registering",
  );
});

test("the required check keeps its name, and the job has no if: of its own, so a fork's pull request never skips it", () => {
  const { header } = checkJob();
  assert.match(
    `\n${header}\n`,
    /\n {4}name: manifest, bundle and tests\n/,
    "the ruleset requires the check by this exact name",
  );
  assert.doesNotMatch(`\n${header}`, /\n {4}if:/, "a job-level if: skips the job, and a skipped required check passes");
});

test("on a fork's pull request the first step fails the check, with a message, before anything is checked out", () => {
  const { steps } = checkJob();
  const first = steps[0];
  assert.doesNotMatch(first, /uses:/, "the first step checks nothing out and runs no action");
  assert.ok(first.includes(`if: ${FORK}`), `the first step runs only for a fork's pull request:\n${first}`);
  assert.match(first, /::error[^\n]*fork/i, "it says why");
  assert.match(first, /\n\s+exit 1\s*$/, "and fails");
  // Every later step runs only after the steps before it succeeded: none overrides that with always() or failure().
  for (const s of steps.slice(1)) assert.doesNotMatch(s, /\b(always|failure|cancelled)\(\)/, s.split("\n")[0]);
  // The control: for this repository's own branch the condition is false, so the check goes on.
  assert.ok(!FORK.includes("== github.repository"));
});

// The workflow has a job per concern. Each one runs on the same runner as the required check, so each one refuses a
// fork's pull request the same way; and none waits on another, because a job is skipped when one it needs fails.
test("every job refuses a fork's pull request at its first step, and none is skipped by a needs: or an if: of its own", () => {
  const ci = ciText();
  const jobs = ci
    .slice(ci.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[\w-]+:\n)/)
    .slice(1);
  assert.ok(jobs.length >= 5, `the jobs were read: ${jobs.length}`);
  for (const job of jobs) {
    const id = job.split("\n")[0].trim();
    const [header, body] = job.split(/\n {4}steps:\n/);
    assert.ok(body, `${id} has steps`);
    const first = body.split(/\n(?= {6}- )/)[0];
    assert.doesNotMatch(first, /uses:/, `${id}: the first step checks nothing out and runs no action`);
    assert.ok(first.includes(`if: ${FORK}`), `${id}: the first step runs only for a fork's pull request`);
    assert.match(first, /::error[^\n]*fork/i, `${id}: it says why`);
    assert.match(first, /\n\s+exit 1\s*$/, `${id}: and fails`);
    assert.doesNotMatch(header, /\n {4}(if|needs):/, `${id} is never skipped`);
    assert.match(`${header}\n`, /\n {4}runs-on: runnersio-2vcpu-ubuntu-2404\n/, id);
    assert.doesNotMatch(
      body.slice(first.length),
      /\b(always|failure|cancelled)\(\)/,
      `${id}: no step runs after a failed one`,
    );
  }
});

test("the workflow stays read-only and secret-free: no pull_request_target, no secrets, no persisted credentials", () => {
  const ci = ciText();
  assert.doesNotMatch(ci, /pull_request_target/);
  assert.doesNotMatch(ci, /\$\{\{[^}]*\bsecrets\b/, "no expression reads a secret");
  assert.match(ci, /\npermissions:\n {2}contents: read\n/);
  const { steps } = checkJob();
  const checkout = steps.find((s) => /uses: actions\/checkout@/.test(s));
  assert.ok(checkout, "the checkout step");
  assert.match(checkout, /persist-credentials: false/);
});

// What somebody who wants to contribute is told, and where a report goes.
test("CONTRIBUTING says a pull request is a proposal, why a fork's check is red, how to run the checks, and where a vulnerability goes", () => {
  const text = read("CONTRIBUTING.md");
  assert.match(text, /`main` only ever holds released versions/);
  assert.match(text, /Pull requests are welcome, as proposals\./);
  assert.match(text, /`Co-authored-by`\s+line that credits you/);
  assert.match(text, /never merged here/);
  assert.match(text, /refuses a fork's pull request before anything is checked out/, "why the check is red");
  assert.match(text, /says nothing about your change/);
  assert.ok(text.includes("\nnpm ci --ignore-scripts\nnpm run check\n"), "the one command, with no install scripts");
  assert.ok(text.includes("\nnpm run test:node20\n"), "and the oldest Node.js");
  assert.match(text, /Reasons, not history/, "the comment policy");
  assert.match(text, /docs\/decisions\//);
  assert.match(text, /do not open a public issue or pull request for a vulnerability/i);
  assert.match(text, /https:\/\/github\.com\/runners-io\/claude-plugin\/security\/advisories\/new/);
  assert.match(text, /security@runners\.io/);
  // The scripts it names are real.
  const scripts = JSON.parse(read("channel", "package.json")).scripts;
  for (const name of ["check", "test:node20", "build", "verify-bundle", "format"]) {
    assert.ok(scripts[name], `the ${name} script`);
    assert.ok(text.includes(`npm run ${name}`), `CONTRIBUTING names npm run ${name}`);
  }
});

test("the fork refusal in CI points at CONTRIBUTING, and the README's Development section links it", () => {
  const refusals = ciText()
    .split("\n")
    .filter((line) => line.includes("::error::"));
  assert.ok(refusals.length >= 5, "one per job");
  for (const line of refusals)
    assert.ok(line.includes("https://github.com/runners-io/claude-plugin/blob/main/CONTRIBUTING.md"), line.trim());
  const readme = read("README.md");
  const development = readme.slice(readme.indexOf("\n## Development"), readme.indexOf("\n## Licence"));
  assert.ok(development.includes("(CONTRIBUTING.md)"));
  assert.ok(development.includes("(CODE_OF_CONDUCT.md)"));
});

test("the code of conduct is the Contributor Covenant 2.1, with the address reports go to", () => {
  const text = read("CODE_OF_CONDUCT.md");
  assert.match(text, /^# Contributor Covenant Code of Conduct\n/);
  assert.match(text, /version 2\.1/);
  assert.match(text, /https:\/\/www\.contributor-covenant\.org\/version\/2\/1\/code_of_conduct\.html/);
  assert.match(text, /reported to the community leaders responsible for enforcement at\nsecurity@runners\.io\./);
  for (const heading of [
    "Our Pledge",
    "Our Standards",
    "Enforcement Responsibilities",
    "Scope",
    "Enforcement",
    "Enforcement Guidelines",
    "Attribution",
  ])
    assert.ok(text.includes(`\n## ${heading}\n`), heading);
  assert.doesNotMatch(text, /\[INSERT CONTACT METHOD\]/);
});

test("an issue is a form that asks for versions and the doctor's output, and a vulnerability is sent to private reporting", () => {
  const config = read(".github", "ISSUE_TEMPLATE", "config.yml");
  assert.match(config, /^blank_issues_enabled: false$/m);
  assert.match(config, /url: https:\/\/github\.com\/runners-io\/claude-plugin\/security\/advisories\/new/);
  assert.match(config, /url: https:\/\/www\.runners\.io\/docs\/help\/support/);
  const bug = read(".github", "ISSUE_TEMPLATE", "bug.yml");
  for (const id of ["plugin-version", "claude-code-version", "os", "doctor", "steps", "redacted"])
    assert.ok(bug.includes(`\n    id: ${id}\n`), `the ${id} field`);
  assert.match(bug, /\/runners-io:doctor/);
  assert.match(bug, /take out tokens and the names of private repositories/);
  assert.match(bug, /security\/advisories\/new/, "and where a vulnerability goes instead");
  const template = read(".github", "PULL_REQUEST_TEMPLATE.md");
  assert.match(template, /A pull request here is a proposal/);
  assert.match(template, /fails at its first step by design/);
  assert.match(template, /`npm run check` passes/);
});
