// @ts-check
/**
 * Server-sent events, from the text of a stream as it arrives. The same parser as
 * cadence's front end (frontend/lib/sse.ts), with the same tests.
 *
 * Lines may end in \n, \r\n or \r, and a chunk may end anywhere.
 */

/**
 * @typedef {object} SseEvent
 * @property {string} event `event:` field, or "message" when the frame omits it.
 * @property {string} data  `data:` lines joined with "\n", per the spec.
 */

export class SseParser {
  #buffer = "";
  #pendingCR = false;

  /**
   * Takes the next chunk, and gives the events that are complete with it.
   *
   * @param {string} chunk
   * @returns {SseEvent[]}
   */
  push(chunk) {
    // A \r at the end may be half of a \r\n. Counted as a line ending of its own,
    // the \n that follows would make a blank line, and end the event early.
    let normalised = "";
    if (this.#pendingCR) {
      normalised = "\n";
      if (chunk.startsWith("\n")) chunk = chunk.slice(1);
      this.#pendingCR = false;
    }
    if (chunk.endsWith("\r")) {
      this.#pendingCR = true;
      chunk = chunk.slice(0, -1);
    }
    normalised += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    this.#buffer += normalised;

    const parts = this.#buffer.split("\n\n");
    this.#buffer = parts.pop() ?? "";

    /** @type {SseEvent[]} */
    const out = [];
    for (const part of parts) {
      const e = parseFrame(part);
      if (e) out.push(e);
    }
    return out;
  }

  /**
   * What is left at the end, from a server that didn't close its last event.
   *
   * @returns {SseEvent[]}
   */
  flush() {
    if (this.#pendingCR) {
      this.#buffer += "\n";
      this.#pendingCR = false;
    }
    const rest = this.#buffer;
    this.#buffer = "";
    const e = rest.trim() ? parseFrame(rest) : null;
    return e ? [e] : [];
  }
}

/**
 * One frame (the text between two blank lines) into an event, or null.
 *
 * @param {string} frame
 * @returns {SseEvent | null}
 */
function parseFrame(frame) {
  let event = "message";
  /** @type {string[]} */
  const data = [];

  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue; // a comment, to keep the connection open

    const i = line.indexOf(":");
    const field = i === -1 ? line : line.slice(0, i);
    // One space after the colon isn't part of the value. A second one is.
    let value = i === -1 ? "" : line.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") event = value.trim();
    else if (field === "data") data.push(value);
  }

  if (!data.length) return null;
  return { event, data: data.join("\n") };
}
