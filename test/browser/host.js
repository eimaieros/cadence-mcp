// The other side of the card: a page that shows it the way a chat would, with
// the host code from the MCP Apps kit.

import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

/**
 * @param {{ html: string, result: any, theme: "light" | "dark", canMessage: boolean }} options
 */
export async function show({ html, result, theme, canMessage }) {
  const frame = document.createElement("iframe");
  // No allow-same-origin: the card can't reach the page around it.
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width: 100%; height: 40px; border: 0";
  document.body.replaceChildren(frame);
  document.documentElement.style.colorScheme = theme;

  const seen = { heights: /** @type {number[]} */ ([]), messages: /** @type {any[]} */ ([]) };
  const bridge = new AppBridge(null, { name: "test-host", version: "0" }, canMessage ? { message: { text: {} } } : {}, {
    hostContext: { theme, displayMode: "inline" },
  });
  bridge.onsizechange = ({ height }) => {
    if (!height) return;
    seen.heights.push(height);
    frame.style.height = `${height}px`;
  };
  bridge.onmessage = async (params) => {
    seen.messages.push(params);
    return {};
  };
  const ready = new Promise((resolve) => (bridge.oninitialized = () => resolve(undefined)));

  const target = /** @type {Window} */ (frame.contentWindow);
  await bridge.connect(new PostMessageTransport(target, target));
  frame.srcdoc = html;
  await ready;
  await bridge.sendToolInput({ arguments: {} });
  await bridge.sendToolResult(result);
  return seen;
}

Object.assign(window, { show });
