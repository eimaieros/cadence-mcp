// @ts-check
/**
 * The cadence API, for the tools.
 *
 * It signs in with the configured account and keeps the tokens in memory. A
 * refresh token works once, so when several calls get a 401 together they all
 * wait for the same refresh: a second one would use a token that is spent.
 *
 * Whatever isn't a 2xx becomes a CadenceError, with what cadence said, the id to
 * find it in its logs, and how long to wait if it asked for that.
 */

import { SseParser } from "./sse.js";

/** Endpoints that must never trigger a token refresh on 401. */
const AUTH_PATHS = new Set(["/auth/login", "/auth/refresh", "/auth/logout", "/auth/register"]);

/** Longer than this, it isn't a question any more. */
const MAX_STREAM_CHARS = 64 * 1024;

export class CadenceError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, requestId?: string | null, retryAfter?: number | null }} [info]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = "CadenceError";
    /** HTTP status, or 0 when the request never got a response. */
    this.status = info.status ?? 0;
    this.requestId = info.requestId ?? null;
    /** Seconds the API asked us to wait (429 only). */
    this.retryAfter = info.retryAfter ?? null;
  }
}

/**
 * @typedef {object} ClientOptions
 * @property {string} baseUrl
 * @property {string} email
 * @property {string} password
 * @property {typeof fetch} [fetch]
 * @property {number} [timeoutMs]      per request, default 30 s
 * @property {number} [modelTimeoutMs] when a model is writing, default 120 s
 */

/**
 * @typedef {object} CallOptions
 * @property {string} [requestId]  sent as X-Request-ID; cadence logs it and echoes it back
 */

export class CadenceClient {
  #base;
  #email;
  #password;
  #fetch;
  #timeoutMs;
  #modelTimeoutMs;

  /** @type {string | null} */
  #access = null;
  /** @type {string | null} */
  #refresh = null;
  /** @type {Promise<void> | null} */
  #renewing = null;

  /** @param {ClientOptions} opts */
  constructor(opts) {
    this.#base = opts.baseUrl.replace(/\/+$/, "");
    this.#email = opts.email;
    this.#password = opts.password;
    this.#fetch = opts.fetch ?? globalThis.fetch;
    this.#timeoutMs = opts.timeoutMs ?? 30_000;
    this.#modelTimeoutMs = opts.modelTimeoutMs ?? 120_000;
  }

  // ------------------------------------------------------------------------
  // Authentication
  // ------------------------------------------------------------------------

  /** True once a token pair is held. Exposed for tests and diagnostics only. */
  get authenticated() {
    return this.#access !== null;
  }

  async #login() {
    const res = await this.#send("POST", "/auth/login", {
      body: { email: this.#email, password: this.#password },
      auth: false,
    });
    if (!res.ok) throw await toError(res, "Could not log in to cadence");
    this.#store(await res.json());
  }

  /**
   * A working pair of tokens: refreshed if that works, a new sign-in if not.
   * One at a time.
   */
  #renew() {
    if (this.#renewing) return this.#renewing;
    this.#renewing = (async () => {
      try {
        if (this.#refresh) {
          const res = await this.#send("POST", "/auth/refresh", {
            body: { refresh_token: this.#refresh },
            auth: false,
          });
          if (res.ok) {
            this.#store(await res.json());
            return;
          }
          // Refused: it is spent or revoked, and won't work again.
        }
        this.#access = null;
        this.#refresh = null;
        await this.#login();
      } finally {
        this.#renewing = null;
      }
    })();
    return this.#renewing;
  }

  /** @param {any} pair */
  #store(pair) {
    if (!pair || typeof pair.access_token !== "string" || typeof pair.refresh_token !== "string") {
      throw new CadenceError("cadence returned an unexpected token response");
    }
    this.#access = pair.access_token;
    this.#refresh = pair.refresh_token;
  }

  // ------------------------------------------------------------------------
  // Transport
  // ------------------------------------------------------------------------

  /**
   * One HTTP exchange. No retries here; see #call.
   *
   * @param {string} method
   * @param {string} path
   * @param {{ body?: unknown, auth?: boolean, requestId?: string, signal?: AbortSignal, accept?: string }} [o]
   */
  async #send(method, path, o = {}) {
    /** @type {Record<string, string>} */
    const headers = { Accept: o.accept ?? "application/json" };
    if (o.body !== undefined) headers["Content-Type"] = "application/json";
    if (o.auth !== false && this.#access) headers.Authorization = `Bearer ${this.#access}`;
    if (o.requestId) headers["X-Request-ID"] = o.requestId;

    try {
      return await this.#fetch(`${this.#base}${path}`, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal: o.signal ?? AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "failed";
      throw new CadenceError(`Request to cadence ${reason} (${method} ${path})`, {
        requestId: o.requestId ?? null,
      });
    }
  }

  /**
   * A call that survives an expired access token. It can be repeated after a 401
   * whatever it does: cadence checks the token first, so nothing was written.
   *
   * @param {string} method
   * @param {string} path
   * @param {{ body?: unknown, requestId?: string, signal?: AbortSignal, accept?: string }} [o]
   */
  async #call(method, path, o = {}) {
    if (!this.#access) await this.#renew();
    const used = this.#access;
    let res = await this.#send(method, path, o);

    if (res.status === 401 && !AUTH_PATHS.has(path)) {
      // A body that nobody reads keeps its connection.
      await res.body?.cancel().catch(() => {});
      // Another call may have refreshed them while this one was on its way.
      if (this.#access === used) await this.#renew();
      res = await this.#send(method, path, o);
    }
    return res;
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {{ body?: unknown, signal?: AbortSignal } & CallOptions} [o]
   */
  async #json(method, path, o = {}) {
    const res = await this.#call(method, path, o);
    if (!res.ok) throw await toError(res);
    if (res.status === 204) return null;
    return res.json();
  }

  // ------------------------------------------------------------------------
  // API
  // ------------------------------------------------------------------------

  /** @param {number} limit @param {CallOptions} [o] */
  listSessions(limit, o = {}) {
    return this.#json("GET", `/sessions?limit=${encodeURIComponent(limit)}`, o);
  }

  /**
   * @param {{ role_title: string, seniority?: string, focus_areas?: string[], job_description?: string }} input
   * @param {CallOptions} [o]
   */
  createSession(input, o = {}) {
    return this.#json("POST", "/sessions", { ...o, body: input });
  }

  /** @param {string} id @param {CallOptions} [o] */
  getSession(id, o = {}) {
    return this.#json("GET", `/sessions/${encodeURIComponent(id)}`, o);
  }

  /** @param {string} id @param {CallOptions} [o] */
  getCost(id, o = {}) {
    return this.#json("GET", `/sessions/${encodeURIComponent(id)}/cost`, o);
  }

  /**
   * What the interviewer looked up before each question, oldest first.
   *
   * @param {string} id
   * @param {CallOptions} [o]
   */
  listToolCalls(id, o = {}) {
    return this.#json("GET", `/sessions/${encodeURIComponent(id)}/tool-calls`, o);
  }

  /** @param {string} id @param {string} content @param {CallOptions} [o] */
  submitAnswer(id, content, o = {}) {
    return this.#json("POST", `/sessions/${encodeURIComponent(id)}/answers`, {
      ...o,
      body: { content },
    });
  }

  /**
   * Scoring reads the whole interview, and cadence asks up to three times for a
   * scorecard that fits. Half a minute may not do.
   *
   * @param {string} id
   * @param {CallOptions} [o]
   */
  completeSession(id, o = {}) {
    const signal = AbortSignal.timeout(this.#modelTimeoutMs);
    return this.#json("POST", `/sessions/${encodeURIComponent(id)}/complete`, { ...o, signal });
  }

  /** @param {string} id @param {CallOptions} [o] */
  deleteSession(id, o = {}) {
    return this.#json("DELETE", `/sessions/${encodeURIComponent(id)}`, o);
  }

  /**
   * Ask for the next question and wait for all of it. A tool call has one
   * result, so the words that arrive on the way are only counted. What comes
   * back is the text in the `done` event, as cadence stored it.
   *
   * @param {string} id
   * @param {CallOptions} [o]
   * @returns {Promise<{ index: number, content: string, cost_usd: number }>}
   */
  async streamQuestion(id, o = {}) {
    const signal = AbortSignal.timeout(this.#modelTimeoutMs);
    const res = await this.#call("POST", `/sessions/${encodeURIComponent(id)}/stream`, {
      ...o,
      signal,
      accept: "text/event-stream",
    });
    if (!res.ok) throw await toError(res);
    if (!res.body) throw new CadenceError("cadence sent an empty stream", meta(res));

    const parser = new SseParser();
    const decoder = new TextDecoder();
    let streamed = 0;
    /** @type {{ index: number, content: string, cost_usd: number } | null} */
    let done = null;

    /** @param {import("./sse.js").SseEvent[]} events */
    const handle = (events) => {
      for (const e of events) {
        const data = safeJson(e.data);
        if (e.event === "token") {
          streamed += typeof data?.text === "string" ? data.text.length : 0;
          if (streamed > MAX_STREAM_CHARS) {
            throw new CadenceError("The question stream exceeded the size limit; stopped reading.", meta(res));
          }
        } else if (e.event === "error") {
          const detail = typeof data?.detail === "string" ? data.detail : "The interviewer failed mid-stream.";
          throw new CadenceError(detail, { ...meta(res), status: 502 });
        } else if (e.event === "done") {
          if (typeof data?.content !== "string") {
            throw new CadenceError("cadence ended the stream without the question text", meta(res));
          }
          done = { index: Number(data.index), content: data.content, cost_usd: Number(data.cost_usd ?? 0) };
        }
      }
    };

    const reader = res.body.getReader();
    try {
      for (;;) {
        const { value, done: ended } = await reader.read();
        if (ended) break;
        handle(parser.push(decoder.decode(value, { stream: true })));
        if (done) break;
      }
      if (!done) handle(parser.push(decoder.decode()).concat(parser.flush()));
    } catch (err) {
      if (err instanceof CadenceError) throw err;
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new CadenceError(
        timedOut ? "The question stream timed out." : "The question stream broke off.",
        meta(res),
      );
    } finally {
      reader.cancel().catch(() => {});
    }

    if (!done) throw new CadenceError("The question stream ended before the question was complete.", meta(res));
    return done;
  }
}

/** @param {Response} res */
function meta(res) {
  return { status: res.status, requestId: res.headers.get("x-request-id") };
}

/** @param {string} text */
function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * FastAPI sends `{"detail": "..."}` for the errors cadence raises, and a list of
 * `{loc, msg}` for input that isn't valid. Either way, one sentence.
 *
 * @param {Response} res
 * @param {string} [fallback]
 */
async function toError(res, fallback) {
  let detail = "";
  try {
    const body = await res.json();
    if (typeof body?.detail === "string") detail = body.detail;
    else if (Array.isArray(body?.detail)) {
      detail = body.detail
        .map((/** @type {any} */ d) => [Array.isArray(d?.loc) ? d.loc.slice(1).join(".") : "", d?.msg].filter(Boolean).join(": "))
        .join("; ");
    }
  } catch {
    // Not JSON: an error page from a proxy, say. There is still the status.
  }
  const retry = Number(res.headers.get("retry-after"));
  return new CadenceError(detail || fallback || `cadence answered HTTP ${res.status}`, {
    ...meta(res),
    retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null,
  });
}
