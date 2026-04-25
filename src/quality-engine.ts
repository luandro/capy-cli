import * as github from "./github.js";
import * as config from "./config.js";
import * as greptile from "./greptile.js";
import * as api from "./api.js";
import type { Task, QualityGate, QualityResult, PRData } from "./types.js";

function getGreptileStatusCheck(pr: PRData | null): string | null {
  if (!pr?.statusCheckRollup) return null;
  const c = pr.statusCheckRollup.find(c =>
    (c.name || c.context || "").toLowerCase().includes("greptile")
  );
  if (!c) return null;
  if (c.conclusion === "SUCCESS" || c.status === "COMPLETED") return "success";
  if (c.conclusion === "FAILURE" || c.conclusion === "ERROR") return "failure";
  if (c.status === "IN_PROGRESS" || c.status === "QUEUED" || c.status === "PENDING") return "pending";
  return null;
}

function summarize(gates: QualityGate[]): { pass: boolean; passed: number; total: number; summary: string } {
  const passed = gates.filter(g => g.pass).length;
  const total = gates.length;
  const allPass = gates.every(g => g.pass);
  const failing = gates.filter(g => !g.pass);

  let summary: string;
  if (allPass) {
    summary = `${passed}/${total} gates passing. Ready to merge.`;
  } else {
    summary = `${passed}/${total} gates passing:\n` +
      failing.map(g => `  - ${g.name}: ${g.detail}`).join("\n");
  }
  return { pass: allPass, passed, total, summary };
}

/**
 * Shared gate logic for PR open state, CI, Greptile, and threads.
 * Appends gates to the provided array.
 */
async function runGates(
  gates: QualityGate[],
  repo: string,
  prNum: number,
  pr: PRData | null,
): Promise<void> {
  const cfg = config.load();
  const thresholds = cfg.quality || { reviewProvider: "greptile", requireTests: false };
  const reviewProvider = thresholds.reviewProvider || "greptile";
  const hasGreptileKey = !!(cfg.greptileApiKey || process.env.GREPTILE_API_KEY);
  const useGreptile = (reviewProvider === "greptile" || reviewProvider === "both") && hasGreptileKey;
  const useCapy = reviewProvider === "capy" || reviewProvider === "both";
  const defaultBranch = cfg.repos.find(r => r.repoFullName === repo)?.branch || "main";

  // PR state
  if (pr) {
    const merged = pr.state === "MERGED";
    const open = pr.state === "OPEN";
    gates.push({
      name: "pr_open",
      pass: merged || open,
      detail: `${pr.state}${pr.reviewDecision ? ` (${pr.reviewDecision})` : ""}`,
    });
  }

  // CI
  const ci = github.getCIStatus(repo, prNum, pr);
  if (ci) {
    const nonGreptile = (f: { name: string }) => !(f.name || "").toLowerCase().includes("greptile");
    const failures = ci.failing.filter(nonGreptile);
    const pending = ci.pending.filter(nonGreptile);
    const ciGreen = failures.length === 0 && pending.length === 0;
    const greptileCheck = !ci.failing.every(nonGreptile) || !ci.pending.every(nonGreptile);

    gates.push({
      name: "ci",
      pass: ciGreen || ci.noChecks,
      detail: ci.noChecks ? "No CI configured" :
        ciGreen ? `${ci.total - (greptileCheck ? 1 : 0)} passing` :
        `${failures.length} failing: ${failures.map(f => f.name).join(", ")}`,
      failing: failures,
      pending,
    });
  }

  // Greptile
  if (useGreptile) {
    const status = getGreptileStatusCheck(pr);
    if (status === "pending") {
      gates.push({ name: "greptile", pass: false, detail: "Review still processing" });
    } else {
      const unaddressed = await greptile.getUnaddressedIssues(repo, prNum, defaultBranch);
      gates.push({
        name: "greptile",
        pass: unaddressed.length === 0,
        detail: unaddressed.length === 0
          ? "All issues addressed"
          : `${unaddressed.length} unaddressed: ${unaddressed.slice(0, 3).map(u => `${u.file}:${u.line}`).join(", ")}`,
        issues: unaddressed,
      });
      if (status === "failure") {
        gates.push({ name: "greptile_check", pass: false, detail: "Status check failing" });
      } else if (status === "success") {
        gates.push({ name: "greptile_check", pass: true, detail: "Status check passing" });
      }
    }
  }

  // Threads
  if (useCapy) {
    const unresolved = github.getUnresolvedThreads(repo, prNum);
    gates.push({
      name: "threads",
      pass: unresolved.length === 0,
      detail: unresolved.length === 0 ? "No unresolved threads" : `${unresolved.length} unresolved`,
      threads: unresolved,
    });
  }
}

export async function check(task: Task): Promise<QualityResult> {
  const gates: QualityGate[] = [];

  const hasPR = !!(task.pullRequest && task.pullRequest.number);
  gates.push({ name: "pr_exists", pass: hasPR, detail: hasPR ? `PR#${task.pullRequest!.number}` : "No PR created" });

  if (!hasPR) {
    return {
      pass: false, passed: 0, total: 1, gates,
      summary: "No PR. Create one first: capy pr " + (task.identifier || task.id),
    };
  }

  const cfg = config.load();
  const repo = task.pullRequest!.repoFullName || (cfg.repos[0] && cfg.repos[0].repoFullName);
  if (!repo) {
    return { pass: false, passed: 0, total: 1, gates, summary: "No repo configured. Run: capy init" };
  }
  const prNum = task.pullRequest!.number!;

  const pr = github.getPR(repo, prNum);
  await runGates(gates, repo, prNum, pr);

  // Tests gate (requires Capy diff API, only available for tasks)
  const thresholds = cfg.quality || { reviewProvider: "greptile", requireTests: false };
  if (thresholds.requireTests) {
    let diffFiles = null;
    try { diffFiles = (await api.getDiff(task.identifier || task.id)).files || null; } catch {}
    const hasTests = diffFiles ? github.diffHasTests(diffFiles) : false;
    gates.push({ name: "tests", pass: hasTests, detail: hasTests ? "Tests in diff" : "No test files in diff" });
  }

  const result = summarize(gates);
  return { ...result, gates };
}

/**
 * Run quality gates directly on a GitHub PR, without requiring a Capy task.
 * Skips the `tests` gate (needs Capy diff API) and `pr_exists` (we know it exists).
 */
export async function checkPR(repo: string, prNum: number): Promise<QualityResult> {
  const gates: QualityGate[] = [];

  // PR exists (we know it does since caller found it)
  gates.push({ name: "pr_exists", pass: true, detail: `PR#${prNum}` });

  const pr = github.getPR(repo, prNum);
  await runGates(gates, repo, prNum, pr);

  const result = summarize(gates);
  return { ...result, gates };
}
