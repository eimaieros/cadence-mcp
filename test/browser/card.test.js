// The scorecard card in a real browser, shown by the host code of the MCP Apps
// kit. Everything it shows comes from a tool call to the server.
//
//   npx playwright install --only-shell chromium && npm run test:card
//   CARD_PICTURE=card.png npm run test:card    # and keep a picture of it

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { build } from "esbuild";
import { chromium } from "playwright";
import { AuditLog } from "../../src/audit.js";
import { CadenceClient } from "../../src/client.js";
import { createServer } from "../../src/server.js";
import { ACCOUNT, startFakeCadence } from "../fake-cadence.js";

/** What a host adds when the server asks for nothing from the network. */
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'";

/** @type {Awaited<ReturnType<typeof startFakeCadence>>} */
let api;
/** @type {import("playwright").Browser} */
let browser;
/** @type {string} */
let hostScript;
/** @type {string} */
let html;
/** @type {any} */
let result;

before(async () => {
  api = await startFakeCadence();
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const bundle = await build({
    entryPoints: [new URL("./host.js", import.meta.url).pathname],
    bundle: true,
    write: false,
    logLevel: "silent",
  });
  hostScript = bundle.outputFiles[0].text;

  const server = createServer({ client: new CadenceClient({ baseUrl: api.url, ...ACCOUNT }), audit: new AuditLog(null) });
  const mcp = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: {} } });
  mcp.setRequestHandler("elicitation/create", async () => ({ action: "accept", content: { confirm: true } }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);

  /** @param {string} name @param {Record<string, unknown>} args */
  const call = async (name, args) => /** @type {any} */ (await mcp.callTool({ name, arguments: args }));
  const started = await call("start_interview", { role_title: "Backend Engineer", seniority: "senior" });
  const session_id = started.content[0].text.match(/[0-9a-f-]{36}/)[0];
  await call("ask_next_question", { session_id });
  await call("submit_answer", { session_id, answer: "We rolled back first." });
  result = await call("finish_interview", { session_id });

  const tool = (await mcp.listTools()).tools.find((t) => t.name === "finish_interview");
  const uri = /** @type {any} */ (tool?._meta)?.ui.resourceUri;
  const page = /** @type {any} */ ((await mcp.readResource({ uri })).contents[0]);
  assert.equal(page.mimeType, "text/html;profile=mcp-app");
  html = page.text.replace("<meta charset", `<meta http-equiv="Content-Security-Policy" content="${CSP}">\n<meta charset`);
});

after(async () => {
  await browser?.close();
  await api?.close();
});

/** @param {{ result?: any, theme?: "light" | "dark", canMessage?: boolean, width?: number }} [o] */
async function show(o = {}) {
  const page = await browser.newPage({ viewport: { width: o.width ?? 680, height: 900 }, deviceScaleFactor: 2 });
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.setContent("<!doctype html><title>host</title><style>body { margin: 0 }</style><body>");
  await page.addScriptTag({ content: hostScript });
  const seen = await page.evaluateHandle((options) => /** @type {any} */ (window).show(options), {
    html, result: o.result ?? result, theme: o.theme ?? "light", canMessage: o.canMessage ?? true,
  });
  const card = page.frameLocator("iframe");
  await card.locator("#card > *").first().waitFor();
  return { page, card, errors, seen: () => seen.jsonValue() };
}

describe("the scorecard card", () => {
  it("shows the scorecard, and takes the height it needs", async () => {
    const { page, card, errors, seen } = await show();
    assert.equal(await card.getByRole("heading", { level: 1 }).innerText(), "Backend Engineer");
    assert.equal(await card.locator(".overall").innerText(), "72 / 100");
    assert.equal(await card.getByRole("img", { name: /out of 5$/ }).count(), 5);
    assert.equal(await card.getByRole("img", { name: "2 out of 5" }).count(), 1);
    assert.equal(await card.getByText("No numbers on impact").count(), 1);

    await page.waitForFunction(() => {
      const frame = /** @type {HTMLIFrameElement} */ (document.querySelector("iframe"));
      return frame.clientHeight > 200;
    });
    assert.ok((await seen()).heights.at(-1) < 700);
    assert.deepEqual(errors, []);
    if (process.env.CARD_PICTURE) await page.locator("iframe").screenshot({ path: process.env.CARD_PICTURE });
  });

  it("asks the chat for another interview about the weakest part", async () => {
    const { page, card, seen } = await show();
    await card.getByRole("button", { name: "Practise specificity again" }).click();
    await page.waitForTimeout(100);
    const [message] = (await seen()).messages;
    assert.equal(message.role, "user");
    assert.match(message.content[0].text, /^Start another practice interview for Backend Engineer \(senior\)/);
  });

  it("has no button where the chat takes no messages", async () => {
    const { card } = await show({ canMessage: false });
    assert.equal(await card.getByRole("button").count(), 0);
  });

  it("follows the theme of the chat", async () => {
    const ink = async (/** @type {"light" | "dark"} */ theme) => {
      const { card } = await show({ theme });
      return card.locator("h1").evaluate((e) => getComputedStyle(e).color);
    };
    assert.notEqual(await ink("light"), await ink("dark"));
  });

  it("shows what a model wrote as text, whatever it wrote", async () => {
    const nasty = structuredClone(result);
    nasty.structuredContent.scorecard.summary = "<img src=x onerror=\"document.title='broken'\"><b>bold</b>";
    const { card, errors } = await show({ result: nasty });
    assert.match(await card.locator(".summary").innerText(), /^<img src=x/);
    assert.equal(await card.locator("img, b").count(), 0);
    assert.deepEqual(errors, []);
  });

  it("says why when there is no scorecard", async () => {
    const { card } = await show({ result: { content: [{ type: "text", text: "Not done: the user did not confirm." }] } });
    assert.equal(await card.locator("#card").innerText(), "Not done: the user did not confirm.");
  });
});
