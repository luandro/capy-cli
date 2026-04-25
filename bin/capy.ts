#!/usr/bin/env bun

import { defineCommand, runMain } from "citty";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");

const main = defineCommand({
  meta: {
    name: "capy",
    version,
    description: "Agent orchestrator with quality gates",
  },
  subCommands: {
    captain:     () => import("../src/commands/agents.js").then(m => m.captain),
    threads:     () => import("../src/commands/threads.js").then(m => m.default),
    models:      () => import("../src/commands/setup.js").then(m => m.models),
    tools:       () => import("../src/commands/setup.js").then(m => m.tools),
    status:      () => import("../src/commands/setup.js").then(m => m.status),
    projects:    () => import("../src/commands/setup.js").then(m => m.projects),
    prs:         () => import("../src/commands/setup.js").then(m => m.prs),
    "review-pr": () => import("../src/commands/quality.js").then(m => m.reviewPR),
    dispatch:    () => import("../src/commands/quality.js").then(m => m.dispatch),
    watch:       () => import("../src/commands/monitoring.js").then(m => m.watch),
    unwatch:     () => import("../src/commands/monitoring.js").then(m => m.unwatch),
    watches:     () => import("../src/commands/monitoring.js").then(m => m.watches),
    _poll:       () => import("../src/commands/monitoring.js").then(m => m._poll),
    init:        () => import("../src/commands/setup.js").then(m => m.init),
    config:      () => import("../src/commands/setup.js").then(m => m.config),
  },
});

runMain(main);
