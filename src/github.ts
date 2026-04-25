import { execFileSync } from "node:child_process";
import type { PRData, CIStatus, GreptileReview, DiffFile, StatusCheck } from "./types.js";

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, "");
}

function ghJson(args: string[], opts: { timeout?: number } = {}): any | null {
  try {
    const raw = execFileSync("gh", args, {
      encoding: "utf8",
      timeout: opts.timeout || 15000,
      maxBuffer: 5 * 1024 * 1024,
    });
    return JSON.parse(stripAnsi(raw));
  } catch {
    return null;
  }
}

function ghRaw(args: string[], opts: { timeout?: number; maxBuffer?: number } = {}): string | null {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      timeout: opts.timeout || 15000,
      maxBuffer: opts.maxBuffer || 5 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

export interface OpenPR {
  number: number;
  title: string;
  state: string;
  url: string;
  headRef: string;
  baseRef: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  repoFullName: string;
}

export function listOpenPRs(repo: string, limit = 20): OpenPR[] {
  const data = ghJson(["pr", "list", "--repo", repo, "--state", "open", "--limit", String(limit), "--json",
    "number,title,url,headRefName,baseRefName,author,createdAt,updatedAt,additions,deletions,changedFiles"]);
  if (!data || !Array.isArray(data)) return [];
  return data.map((pr: any) => ({
    number: pr.number,
    title: pr.title || "",
    state: "OPEN",
    url: pr.url || "",
    headRef: pr.headRefName || "",
    baseRef: pr.baseRefName || "",
    author: pr.author?.login || pr.author || "",
    createdAt: pr.createdAt || "",
    updatedAt: pr.updatedAt || "",
    additions: pr.additions || 0,
    deletions: pr.deletions || 0,
    changedFiles: pr.changedFiles || 0,
    repoFullName: repo,
  }));
}

export function getPR(repo: string, number: number): PRData | null {
  return ghJson(["pr", "view", String(number), "--repo", repo, "--json",
    "state,mergeable,mergedAt,closedAt,headRefName,baseRefName,title,body,url,number,additions,deletions,changedFiles,reviewDecision,statusCheckRollup,reviews,comments"]);
}

export function getPRReviewComments(repo: string, number: number): any[] {
  try {
    const raw = ghRaw(["api", `repos/${repo}/pulls/${number}/comments`, "--paginate"], {
      timeout: 15000, maxBuffer: 5 * 1024 * 1024,
    });
    if (!raw) return [];
    return JSON.parse(stripAnsi(raw));
  } catch { return []; }
}

export function getPRIssueComments(repo: string, number: number): any[] {
  try {
    const raw = ghRaw(["api", `repos/${repo}/issues/${number}/comments`, "--paginate"], {
      timeout: 15000, maxBuffer: 5 * 1024 * 1024,
    });
    if (!raw) return [];
    return JSON.parse(stripAnsi(raw));
  } catch { return []; }
}

export function getCIStatus(repo: string, number: number, prData?: PRData | null): CIStatus | null {
  const pr = prData || getPR(repo, number);
  if (!pr) return null;
  const checks: StatusCheck[] = pr.statusCheckRollup || [];
  const total = checks.length;
  const passing = checks.filter(c =>
    c.conclusion === "SUCCESS" || c.conclusion === "NEUTRAL" || c.status === "COMPLETED"
  ).length;
  const failing = checks.filter(c =>
    c.conclusion === "FAILURE" || c.conclusion === "ERROR" || c.conclusion === "TIMED_OUT"
  );
  const pending = checks.filter(c =>
    c.status === "IN_PROGRESS" || c.status === "QUEUED" || c.status === "PENDING"
  );
  return {
    total,
    passing,
    failing: failing.map(c => ({ name: c.name || c.context || "", conclusion: c.conclusion })),
    pending: pending.map(c => ({ name: c.name || c.context || "", status: c.status })),
    allGreen: total > 0 && failing.length === 0 && pending.length === 0,
    noChecks: total === 0,
  };
}

export function parseGreptileReview(comments: any[]): GreptileReview | null {
  const greptile = comments.find((c: any) =>
    (c.user?.login || "").toLowerCase().includes("greptile") ||
    (c.body || "").includes("Confidence Score")
  );
  if (!greptile) return null;

  const body: string = greptile.body || "";
  const scoreMatch = body.match(/(?:Confidence\s*Score|confidence)[:\s]*(\d(?:\.\d)?)\s*\/\s*5/i);
  const score = scoreMatch ? parseFloat(scoreMatch[1]) : null;

  const logicCount = (body.match(/\bLogic\b/gi) || []).length;
  const syntaxCount = (body.match(/\bSyntax\b/gi) || []).length;
  const styleCount = (body.match(/\bStyle\b/gi) || []).length;

  return {
    score,
    issueCount: logicCount + syntaxCount + styleCount,
    logic: logicCount,
    syntax: syntaxCount,
    style: styleCount,
    body: body.slice(0, 2000),
    url: greptile.html_url,
  };
}

export function diffHasTests(files: DiffFile[]): boolean {
  if (!files) return false;
  return files.some(f => {
    const p = (f.path || f.filename || "").toLowerCase();
    return p.includes("test") || p.includes("spec") || p.includes("__tests__") ||
           p.endsWith(".test.ts") || p.endsWith(".test.js") || p.endsWith("_test.go") ||
           p.endsWith(".spec.ts") || p.endsWith(".spec.js");
  });
}

export function getUnresolvedThreads(repo: string, number: number): { body: string; author: string }[] {
  try {
    const query = `query { repository(owner:"${repo.split("/")[0]}", name:"${repo.split("/")[1]}") { pullRequest(number:${number}) { reviewThreads(first:100) { nodes { isResolved isOutdated comments(first:1) { nodes { body author { login } } } } } } } }`;
    const raw = ghRaw(["api", "graphql", "-f", `query=${query}`], {
      timeout: 15000,
    });
    if (!raw) return [];
    const data = JSON.parse(stripAnsi(raw));
    const threads = data?.data?.repository?.pullRequest?.reviewThreads?.nodes || [];
    return threads.filter((t: any) => !t.isResolved && !t.isOutdated).map((t: any) => ({
      body: t.comments?.nodes?.[0]?.body?.slice(0, 200) || "",
      author: t.comments?.nodes?.[0]?.author?.login || "unknown",
    }));
  } catch { return []; }
}
