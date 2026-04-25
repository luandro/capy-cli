import * as config from "./config.js";
import type { Thread, ThreadMessage, Model, ListResponse } from "./types.js";

async function rawRequest(apiKey: string, server: string, method: string, path: string, body?: unknown): Promise<any> {
  const url = `${server}${path}`;
  const headers: Record<string, string> = {
    "Authorization": `Bearer ${apiKey}`,
    "Accept": "application/json",
  };
  const init: RequestInit = { method, headers };
  if (body) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e: unknown) {
    console.error(`capy: request failed — ${(e as Error).message}`);
    process.exit(1);
  }

  const text = await res.text();
  try {
    const data = JSON.parse(text);
    if (data.error) {
      console.error(`capy: API error — ${data.error.message || data.error.code}`);
      process.exit(1);
    }
    return data;
  } catch {
    console.error("capy: bad API response:", text.slice(0, 200));
    process.exit(1);
  }
}

async function request(method: string, path: string, body?: unknown): Promise<any> {
  const cfg = config.load();
  if (!cfg.apiKey) {
    console.error("capy: API key not configured. Run: capy init");
    process.exit(1);
  }
  return rawRequest(cfg.apiKey, cfg.server, method, path, body);
}

// --- Init helpers (accept key directly, before config is saved) ---
export interface Project {
  id: string;
  name: string;
  description?: string | null;
  taskCode: string;
  repos: { repoFullName: string; branch: string }[];
}

export async function listProjects(apiKey: string, server = "https://capy.ai/api/v1"): Promise<Project[]> {
  const data = await rawRequest(apiKey, server, "GET", "/projects");
  return data.items || [];
}

export async function listModelsWithKey(apiKey: string, server = "https://capy.ai/api/v1"): Promise<Model[]> {
  const data = await rawRequest(apiKey, server, "GET", "/models");
  return data.models || [];
}

// --- Threads ---
export async function createThread(prompt: string, model?: string, repos?: unknown[]): Promise<Thread> {
  const cfg = config.load();
  return request("POST", "/threads", {
    projectId: cfg.projectId,
    prompt,
    model: model || cfg.defaultModel,
    repos: repos || cfg.repos,
  });
}

export async function listThreads(opts: { limit?: number; status?: string } = {}): Promise<ListResponse<Thread>> {
  const cfg = config.load();
  const p = new URLSearchParams({ projectId: cfg.projectId, limit: String(opts.limit || 10) });
  if (opts.status) p.set("status", opts.status);
  return request("GET", `/threads?${p}`);
}

export async function getThread(id: string): Promise<Thread> {
  return request("GET", `/threads/${id}`);
}

export async function messageThread(id: string, msg: string): Promise<unknown> {
  return request("POST", `/threads/${id}/message`, { message: msg });
}

export async function stopThread(id: string): Promise<unknown> {
  return request("POST", `/threads/${id}/stop`);
}

export async function getThreadMessages(id: string, opts: { limit?: number } = {}): Promise<ListResponse<ThreadMessage>> {
  const p = new URLSearchParams({ limit: String(opts.limit || 50) });
  return request("GET", `/threads/${id}/messages?${p}`);
}

// --- Models ---
export async function listModels(): Promise<{ models?: Model[] }> {
  return request("GET", "/models");
}
