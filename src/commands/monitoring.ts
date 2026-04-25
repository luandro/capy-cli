import { defineCommand } from "citty";
import { jsonArg } from "./_shared.js";

export const watch = defineCommand({
  meta: { name: "watch", description: "Poll + notify on completion" },
  args: {
    id: { type: "positional", description: "Thread ID", required: true },
    interval: { type: "string", description: "Poll interval in minutes (1-30)", default: "3" },
    ...jsonArg,
  },
  async run({ args }) {
    const w = await import("../watch.js");
    const config = await import("../config.js");
    const fmt = await import("../output.js");

    const interval = Math.max(1, Math.min(parseInt(args.interval) || config.load().watchInterval, 30));
    const added = w.add(args.id, "thread", interval);

    if (args.json) { fmt.out({ id: args.id, type: "thread", interval, added }); return; }
    if (added) {
      console.log(`Watching ${args.id} (thread) every ${interval}min. Will notify when done.`);
    } else {
      console.log(`Already watching ${args.id}.`);
    }
  },
});

export const unwatch = defineCommand({
  meta: { name: "unwatch", description: "Stop watching" },
  args: {
    id: { type: "positional", description: "Thread ID", required: true },
    ...jsonArg,
  },
  async run({ args }) {
    const w = await import("../watch.js");
    const fmt = await import("../output.js");

    w.remove(args.id);
    if (args.json) { fmt.out({ id: args.id, status: "removed" }); return; }
    console.log(`Stopped watching ${args.id}.`);
  },
});

export const watches = defineCommand({
  meta: { name: "watches", description: "List active watches" },
  args: { ...jsonArg },
  async run({ args }) {
    const w = await import("../watch.js");
    const fmt = await import("../output.js");

    const entries = w.list();
    if (args.json) { fmt.out(entries); return; }
    if (!entries.length) { console.log("No active watches."); return; }
    entries.forEach(e => console.log(`${fmt.pad(e.id.slice(0, 20), 22)} type=${e.type}  every ${e.intervalMin}min  since ${e.created}`));
  },
});

export const _poll = defineCommand({
  meta: { name: "_poll", description: "Internal cron poll", hidden: true },
  args: {
    id: { type: "positional", description: "Thread ID", required: true },
  },
  async run({ args }) {
    const api = await import("../api.js");
    const w = await import("../watch.js");

    const data = await api.getThread(args.id);
    if (data.status === "idle" || data.status === "archived") {
      const taskLines = (data.tasks || []).map(t => `  ${t.identifier}: ${t.title} [${t.status}]`).join("\n");
      const prLines = (data.pullRequests || []).map(p => `  PR#${p.number}: ${p.url} [${p.state}]`).join("\n");
      let msg = `[Capy] Captain thread finished.\nTitle: ${data.title || "(untitled)"}\nStatus: ${data.status}`;
      if (taskLines) msg += `\n\nTasks:\n${taskLines}`;
      if (prLines) msg += `\n\nPRs:\n${prLines}`;
      msg += `\n\nRun: capy review-pr <repo> <pr#> to check quality gates.`;
      w.notify(msg);
      w.remove(args.id);
    }
  },
});
