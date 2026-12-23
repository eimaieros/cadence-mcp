#!/usr/bin/env node
// @ts-check
/** Starts the server on stdio. stdout is the protocol, so messages go to stderr. */

import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { McpServer, createRequestStateCodec } from "@modelcontextprotocol/server";
import { AuditLog } from "./audit.js";
import { CadenceClient } from "./client.js";
import { ConfigError, loadConfig } from "./config.js";
import { registerTools } from "./tools.js";

export const VERSION = "0.2.0";

/** What the model is told: it passes the interview on, it doesn't sit it. */
export const INSTRUCTIONS = [
  "Runs practice technical interviews on cadence.",
  "Flow: start_interview, then ask_next_question and submit_answer in turns, then finish_interview for a scorecard.",
  "Show each question to the user exactly as returned.",
  "Submit the user's own answer; never answer a question on the user's behalf or improve the answer before submitting it.",
].join(" ");

const STATE_KEY = randomBytes(32);

/**
 * @param {{ client: import("./client.js").CadenceClient, audit: AuditLog, newRequestId?: () => string }} deps
 */
export function createServer(deps) {
  // Signs what travels with a question to the person. One key for the process:
  // their answer may come back to another instance.
  /** @type {import("@modelcontextprotocol/server").RequestStateCodec<{ bind: string }>} */
  const stateCodec = createRequestStateCodec({ key: STATE_KEY, ttlSeconds: 900 });
  const server = new McpServer(
    { name: "cadence", version: VERSION },
    { instructions: INSTRUCTIONS, requestState: { verify: stateCodec.verify } },
  );
  registerTools(server, { ...deps, stateCodec });
  return server;
}

async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`cadence-mcp: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const client = new CadenceClient({ baseUrl: config.apiUrl, email: config.email, password: config.password });
  const audit = new AuditLog(config.auditLog);
  // 2026-07-28 clients get the stateless protocol, older ones what they had.
  serveStdio(() => createServer({ client, audit }));
  process.stderr.write(`cadence-mcp ${VERSION}: connected to ${config.apiUrl}\n`);
}

/** Run, or imported by a test? realpath, because npx starts it through a symlink. */
function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((err) => {
    process.stderr.write(`cadence-mcp: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  });
}
