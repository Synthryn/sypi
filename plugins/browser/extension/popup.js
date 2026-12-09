const $ = (id) => document.getElementById(id);
async function show() {
  const { token, port } = await chrome.storage.local.get(["token", "port"]);
  $("port").value = port ?? 17923;
  const status = await chrome.runtime.sendMessage({ type: "status" });
  $("state").textContent =
    `${token ? "Paired" : "Not paired"}; ${status?.connected ? "connected" : "not connected"}; ${status?.attached ?? 0} tab(s) attached`;
}
async function save() {
  const token = $("token").value.trim();
  if (!/^[0-9a-f]{64}$/.test(token)) {
    $("state").textContent = "That is not a SyPi pairing token.";
    return;
  }
  await chrome.storage.local.set({ token, port: Number($("port").value) || 17923 });
  $("token").value = "";
  await chrome.runtime.sendMessage({ type: "reconnect" });
  setTimeout(() => void show(), 500);
}
$("save").addEventListener("click", () => void save());
async function forget() {
  await chrome.storage.local.remove("token");
  await chrome.runtime.sendMessage({ type: "reconnect" });
  await show();
}
$("forget").addEventListener("click", () => void forget());
void show();
