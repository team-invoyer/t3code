import { fillLoginForm } from "./fill.js";

const HOST = "com.invoyer.harness.credentials";
const FIELD_KINDS = new Set(["username", "password", "otp"]);

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

// Returns status words only; the message (and its values) is dropped when this returns.
export async function handleFill(message, api = chrome) {
  const tab = await api.tabs.get(message.tabId).catch(() => null);
  if (!tab) return { status: "tab_not_found" };
  if (!tab.url || originOf(tab.url) !== message.expectedOrigin)
    return { status: "origin_mismatch" };
  const fields = message.fields.filter(
    (field) => FIELD_KINDS.has(field?.kind) && typeof field.value === "string",
  );
  const [injection] = await api.scripting
    .executeScript({
      target: { tabId: message.tabId, frameIds: [0] },
      func: fillLoginForm,
      args: [message.expectedOrigin, fields],
    })
    .catch(() => [undefined]);
  const result = injection?.result;
  if (!result) return { status: "tab_not_found" };
  return result.status === "filled"
    ? { status: "filled", filled: result.filled }
    : { status: result.status };
}

const isFill = (message) =>
  message?.type === "fill" &&
  typeof message.id === "string" &&
  Number.isInteger(message.tabId) &&
  typeof message.expectedOrigin === "string" &&
  Array.isArray(message.fields);

let port = null;

function connect() {
  if (port) return;
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener((message) => {
    if (!isFill(message)) return;
    const { id } = message;
    handleFill(message).then((result) => port?.postMessage({ type: "fill_result", id, ...result }));
  });
  port.onDisconnect.addListener(() => {
    console.warn("harness native host disconnected", chrome.runtime.lastError?.message ?? "");
    port = null;
    setTimeout(connect, 5000);
  });
}

if (globalThis.chrome?.runtime?.connectNative) {
  chrome.runtime.onStartup.addListener(connect);
  chrome.runtime.onInstalled.addListener(connect);
  connect();
}
