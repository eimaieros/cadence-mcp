#!/usr/bin/env node
/**
 * One whole interview through the real server, against a running cadence. CI does
 * it with cadence's main, so that the fake one in test/ can't drift from it.
 *
 *   docker compose up        # in cadence; it needs no API key
 *   npm run e2e              # here
 *
 * It makes an account of its own if CADENCE_EMAIL isn't set, says yes to every
 * question, and deletes the interview.
 */

import { fileURLToPath } from "node:url";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";

const server = fileURLToPath(new URL("../src/server.js", import.meta.url));
/** @type {Record<string, string>} */
const env = { CADENCE_API_URL: "http://localhost:8000", CADENCE_MCP_AUDIT_LOG: "off" };
for (const k of ["CADENCE_API_URL", "CADENCE_EMAIL", "CADENCE_PASSWORD", "CADENCE_MCP_AUDIT_LOG", "PATH", "HOME", "USERPROFILE"]) {
  const value = process.env[k];
  if (value) env[k] = value;
}
if (!env.CADENCE_EMAIL) {
  env.CADENCE_EMAIL = `e2e-${Date.now()}@example.com`;
  env.CADENCE_PASSWORD = "correct-horse-battery";
  const made = await fetch(`${env.CADENCE_API_URL}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: env.CADENCE_EMAIL, password: env.CADENCE_PASSWORD, display_name: "e2e" }),
  });
  if (!made.ok) throw new Error(`cadence would not register an account: HTTP ${made.status}`);
}

const client = new Client({ name: "cadence-mcp-e2e", version: "0" }, { capabilities: { elicitation: {} } });
/** @type {string[]} */
const asked = [];
client.setRequestHandler('elicitation/create', async (req) => {
  asked.push(String(req.params.message));
  return { action: "accept", content: { confirm: true } };
});
await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env }));

/** @param {string} name @param {Record<string, unknown>} [args] */
async function call(name, args = {}) {
  const r = /** @type {any} */ (await client.callTool({ name, arguments: args }));
  const text = r.content.map((/** @type {any} */ c) => c.text).join("\n");
  console.log(`\n### ${name}${r.isError ? "  [isError]" : ""}\n${text}`);
  return { text, isError: Boolean(r.isError), data: r.structuredContent };
}

/** @param {unknown} ok @param {string} what */
function check(ok, what) {
  if (ok) return;
  console.error(`\nFAILED: ${what}`);
  process.exit(1);
}

const { tools } = await client.listTools();
console.log("tools:", tools.map((t) => t.name).join(", "));

const started = await call("start_interview", {
  role_title: "Backend Engineer",
  focus_areas: ["PostgreSQL", "API design"],
  job_description: "Requirements\n- Three years with PostgreSQL in production",
});
const id = started.text.match(/[0-9a-f-]{36}/)?.[0];
check(id, "start_interview gives an ID");

const first = await call("ask_next_question", { session_id: id });
check(!first.isError, "the first question comes");
check((await call("ask_next_question", { session_id: id })).isError, "a second question waits for an answer");
await call("submit_answer", { session_id: id, answer: "I would start from the slow query log, add the index, and compare p95 before and after." });
await call("ask_next_question", { session_id: id });
await call("submit_answer", { session_id: id, answer: "An idempotency key on the POST, stored under a unique constraint." });
const looked = await call("get_tool_calls", { session_id: id });
check(/get_coverage/.test(looked.text) && /search_job_description/.test(looked.text), "the interviewer looked at the coverage and the job ad");
await call("get_budget", { session_id: id });
const scored = await call("finish_interview", { session_id: id });
check(scored.data?.scorecard?.dimensions?.length === 5, "the card gets its five dimensions");
check(asked.length === 1, "it asked before scoring");
await call("finish_interview", { session_id: id });
check(asked.length === 1, "a second time there is nothing to ask");
await call("get_interview", { session_id: id });
check((await call("ask_next_question", { session_id: id })).isError, "a closed interview has no more questions");
check((await call("get_interview", { session_id: "7c0e6f9e-0000-4000-8000-000000000000" })).isError, "somebody else's interview isn't there");
await call("delete_interview", { session_id: id });
check(asked.length === 2, "it asked before deleting");

await client.close();
console.log("\nall of it works");
