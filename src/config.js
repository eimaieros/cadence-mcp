// @ts-check
/** Settings, from the environment. A mistake is one sentence on stderr at startup,
    not a tool call that fails in the middle of a chat. */

import { homedir } from "node:os";
import { join } from "node:path";

export class ConfigError extends Error {}

/**
 * @typedef {object} Config
 * @property {string} apiUrl
 * @property {string} email
 * @property {string} password
 * @property {string | null} auditLog  path of the JSON-lines audit log, or null when switched off
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * @param {Record<string, string | undefined>} env
 * @returns {Config}
 */
export function loadConfig(env) {
  const missing = ["CADENCE_API_URL", "CADENCE_EMAIL", "CADENCE_PASSWORD"].filter((k) => !env[k]?.trim());
  if (missing.length) {
    throw new ConfigError(`Missing ${missing.join(", ")}. See "Configuration" in the README.`);
  }

  const raw = /** @type {string} */ (env.CADENCE_API_URL).trim();
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`CADENCE_API_URL is not a URL: ${raw}`);
  }
  // The password travels. Plain http only where it doesn't leave the machine.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    throw new ConfigError(`CADENCE_API_URL must use https (plain http is allowed for localhost only): ${raw}`);
  }

  const audit = env.CADENCE_MCP_AUDIT_LOG?.trim();
  return {
    apiUrl: url.href.replace(/\/+$/, ""),
    email: /** @type {string} */ (env.CADENCE_EMAIL).trim(),
    password: /** @type {string} */ (env.CADENCE_PASSWORD),
    auditLog: audit === "off" ? null : audit || join(homedir(), ".cadence-mcp", "audit.jsonl"),
  };
}
