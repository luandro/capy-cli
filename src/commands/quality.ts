import { defineCommand } from "citty";
import { modelArgs, jsonArg, resolveModel } from "./_shared.js";
import type { OpenPR } from "../github.js";

export const reviewPR = defineCommand({
  meta: { name: "review-pr", description: "Run quality gates on a PR directly (no task ID needed)" },
  args: {
    repo: { type: "positional", description: "Repository (owner/repo)", required: true },
    number: { type: "positional", description: "PR number", required: true },
    ...jsonArg,
  },
  async run({ args }) {
    const config = await import("../config.js");
    const quality = await import("../quality-engine.js");
    const fmt = await import("../output.js");
    const { log } = await import("@clack/prompts");

    const repo = args.repo as string;
    const prNum = parseInt(args.number as string, 10);
    const cfg = config.load();

    if (isNaN(prNum)) {
      console.error("capy: PR number must be an integer.");
      process.exit(1);
    }

    if (!args.json) {
      log.info(`Review: ${repo} PR#${prNum}\n`);
    }

    const q = await quality.checkPR(repo, prNum);

    if (args.json) {
      fmt.out({ repo, pr: prNum, quality: q });
      return;
    }

    q.gates.forEach(g => {
      const icon = g.pass ? "\u2713" : "\u2717";
      console.log(`  ${icon} ${g.name}: ${g.detail}`);
      if (g.name === "ci" && g.failing?.length) {
        g.failing.forEach(f => console.log(`      \u2717 ${f.name} (${f.conclusion || f.status})`));
      }
      if (g.name === "ci" && g.pending?.length) {
        g.pending.forEach(f => console.log(`      ... ${f.name} (${f.status})`));
      }
      if (g.name === "greptile" && g.issues?.length) {
        g.issues.forEach(u => console.log(`      ${u.file}:${u.line} ${u.body}`));
      }
      if (g.name === "threads" && g.threads?.length) {
        g.threads.forEach(t => console.log(`      ${t.author}: ${(t.body || "").slice(0, 80)}`));
      }
    });

    if (q.pass) {
      log.success(q.summary);
    } else {
      log.warn(q.summary);
    }
  },
});

export const dispatch = defineCommand({
  meta: { name: "dispatch", description: "Dispatch a Capy platform review on a PR via Captain" },
  args: {
    repo: { type: "positional", description: "Repository (owner/repo)", required: false },
    number: { type: "positional", description: "PR number", required: false },
    ...modelArgs,
    ...jsonArg,
  },
  async run({ args }) {
    const api = await import("../api.js");
    const config = await import("../config.js");
    const github = await import("../github.js");
    const fmt = await import("../output.js");
    const { log, spinner } = await import("@clack/prompts");

    const cfg = config.load();
    const model = resolveModel(args) || cfg.defaultModel;

    let repo = args.repo as string | undefined;
    let prNum = args.number ? parseInt(args.number as string, 10) : undefined;

    // If no repo/pr given, show open PRs to pick from
    if (!repo || isNaN(prNum as number)) {
      const repos = cfg.repos || [];
      if (!repos.length) {
        console.error("capy: no repos configured. Run capy init or capy projects --switch <code>.");
        process.exit(1);
      }

      // Collect all open PRs
      const s = spinner();
      s.start("Fetching open PRs...");
      const allPRs: OpenPR[] = [];
      for (const r of repos) {
        const prs = github.listOpenPRs(r.repoFullName, 10);
        allPRs.push(...prs);
      }
      s.stop(`Found ${allPRs.length} open PR${allPRs.length !== 1 ? "s" : ""}`);

      if (!allPRs.length) {
        log.warn("No open PRs found across configured repos.");
        return;
      }

      if (allPRs.length === 1) {
        repo = allPRs[0].repoFullName;
        prNum = allPRs[0].number;
        log.info(`Only one open PR: ${repo}#${prNum}`);
      } else {
        // Interactive select
        const p = await import("@clack/prompts");
        const sel = await p.select({
          message: "Select a PR to review",
          options: allPRs.map(pr => ({
            value: `${pr.repoFullName}#${pr.number}`,
            label: `#${pr.number} ${(pr.title || "").slice(0, 50)}`,
            hint: pr.repoFullName.split("/")[1],
          })),
        });
        if (p.isCancel(sel)) { p.cancel("Cancelled."); process.exit(0); }
        const [r, n] = (sel as string).split("#");
        repo = r;
        prNum = parseInt(n, 10);
      }
    }

    if (!repo || !prNum || isNaN(prNum)) {
      console.error("capy: provide <repo> <pr-number>, e.g. capy dispatch digidem/repo 28");
      process.exit(1);
    }

    // Build the Captain prompt using the platform-supported review syntax
    const prompt = `review PR #${prNum} on ${repo}`;

    if (!args.json) {
      log.info(`Dispatching Capy review on ${repo}#${prNum}...`);
    }

    const data = await api.createThread(prompt, model);

    if (args.json) {
      fmt.out({
        dispatched: true,
        threadId: data.id,
        repo,
        pr: prNum,
        prompt,
        model,
        url: `https://capy.ai/project/${cfg.projectId}/captain/${data.id}`,
      });
      return;
    }

    log.success(`Review dispatched: https://capy.ai/project/${cfg.projectId}/captain/${data.id}`);
    log.info(`Thread: ${data.id}  Model: ${model}`);
    log.info(`Prompt: "${prompt}"`);
    log.info(`Captain will run the Review agent on the PR and post findings as inline GitHub comments.`);
    log.info(`Monitor: capy watch ${data.id}`);
  },
});
