// @ts-check
/**
 * Every tool call, one JSON object per line: who deleted that interview, when,
 * and was anybody asked? The request ID is the one cadence got as X-Request-ID,
 * so a call can be followed into its logs.
 *
 * What a person typed is kept as its length. Passwords and tokens never get here.
 */

import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * @typedef {object} AuditEntry
 * @property {string} tool
 * @property {string} request_id
 * @property {"ok" | "error" | "declined" | "asked"} outcome  "asked": the call returned an input request, and the answer comes back on a retry
 * @property {Record<string, unknown>} args
 * @property {number} duration_ms
 * @property {number} [status]   HTTP status from cadence, when there was one
 * @property {string} [detail]   why it failed or was declined
 */

export class AuditLog {
  /** @type {string | null} */
  #path;
  #warned = false;
  /** @type {Promise<void>} */
  #tail = Promise.resolve();
  /** @type {AuditEntry[] | null} kept in memory only when there is no file, for tests */
  entries;

  /** @param {string | null} path  null keeps entries in memory instead */
  constructor(path) {
    this.#path = path;
    this.entries = path ? null : [];
  }

  /**
   * Never throws: a full disk mustn't turn a call that worked into one that
   * failed. It says so once on stderr, because stdout is the protocol.
   *
   * @param {AuditEntry} entry
   */
  record(entry) {
    const line = { ts: new Date().toISOString(), ...entry };
    if (this.entries) {
      this.entries.push(line);
      return Promise.resolve();
    }
    const path = /** @type {string} */ (this.#path);
    // Chained so lines land in call order even when calls overlap.
    this.#tail = this.#tail
      .then(async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await appendFile(path, JSON.stringify(line) + "\n", { mode: 0o600 });
      })
      .catch((err) => {
        if (!this.#warned) {
          this.#warned = true;
          process.stderr.write(`cadence-mcp: could not write the audit log at ${path}: ${err.message}\n`);
        }
      });
    return this.#tail;
  }
}

/**
 * The arguments, with the texts as their length.
 *
 * @param {Record<string, unknown>} args
 */
export function redact(args) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if ((k === "answer" || k === "job_description") && typeof v === "string") out[`${k}_chars`] = v.length;
    else out[k] = v;
  }
  return out;
}
