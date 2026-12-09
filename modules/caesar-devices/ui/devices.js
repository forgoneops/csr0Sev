const categories = [
  ["chats", "Chats"], ["projects", "Projects"], ["documents", "Documents"],
  ["model-settings", "Model settings"], ["task-runs", "Task runs"],
];
const status = document.querySelector("#status");
const list = document.querySelector("#device-list");
const empty = document.querySelector("#empty-state");
const code = document.querySelector("#pairing-code");
const expiry = document.querySelector("#pairing-expiry");
const ownerHeaders = { "x-caesar-role": "owner" };

async function api(path, init = {}) {
  const response = await fetch(`/api/devices${path}`, {
    ...init,
    headers: { ...ownerHeaders, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

function makeDevice(device) {
  const item = document.createElement("li"); item.className = "device"; item.dataset.deviceId = device.id;
  const head = document.createElement("div"); head.className = "device-head";
  const summary = document.createElement("div");
  const name = document.createElement("h3"); name.textContent = device.name;
  const seen = document.createElement("p"); seen.textContent = `Last seen ${new Date(device.lastSeenAt).toLocaleString()}`;
  summary.append(name, seen);
  const forget = document.createElement("button"); forget.className = "forget"; forget.type = "button"; forget.textContent = "Forget device";
  forget.addEventListener("click", async () => {
    try { await api(`/${encodeURIComponent(device.id)}`, { method: "DELETE" }); status.textContent = `${device.name} forgotten.`; await refresh(); }
    catch (error) { status.textContent = error.message; }
  });
  head.append(summary, forget); item.append(head);
  const controls = document.createElement("div"); controls.className = "categories";
  for (const [category, labelText] of categories) {
    const label = document.createElement("label");
    const input = document.createElement("input"); input.type = "checkbox"; input.checked = Boolean(device.receives[category]);
    input.setAttribute("aria-label", `${labelText} on ${device.name}`);
    input.addEventListener("change", async () => {
      input.disabled = true;
      try {
        await api(`/${encodeURIComponent(device.id)}/receive`, { method: "PATCH", body: JSON.stringify({ category, enabled: input.checked }) });
        status.textContent = `${labelText} ${input.checked ? "enabled" : "disabled"} for ${device.name}.`;
      } catch (error) { input.checked = !input.checked; status.textContent = error.message; }
      finally { input.disabled = false; }
    });
    label.append(input, document.createTextNode(labelText)); controls.append(label);
  }
  item.append(controls); return item;
}

async function refresh() {
  try {
    const result = await api("");
    list.replaceChildren(...result.devices.filter((device) => !device.revokedAt).map(makeDevice));
    empty.hidden = result.devices.some((device) => !device.revokedAt);
    if (!result.devices.length) empty.hidden = false;
  } catch (error) { status.textContent = error.message; }
}

document.querySelector("#new-pairing").addEventListener("click", async () => {
  try {
    const result = await api("/pairings", { method: "POST" });
    code.textContent = result.pairing.code;
    code.dataset.challengeId = result.pairing.challengeId;
    expiry.textContent = `Expires ${new Date(result.pairing.expiresAt).toLocaleTimeString()}. Up to ${result.pairing.maxAttempts} code attempts.`;
    status.textContent = "Pairing code created. Share it only with the device you are pairing.";
  } catch (error) { status.textContent = error.message; }
});
document.querySelector("#refresh-devices").addEventListener("click", refresh);
await refresh();
