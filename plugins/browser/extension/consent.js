const q = new URLSearchParams(location.search);
const ask = q.get("ask");
document.getElementById("title").textContent = q.get("title") || "(untitled)";
document.getElementById("origin").textContent = q.get("origin");
const answer = (allow) => {
  chrome.runtime.sendMessage({ type: "consent", ask, allow });
  window.close();
};
document.getElementById("allow").addEventListener("click", () => answer(true));
document.getElementById("deny").addEventListener("click", () => answer(false));
addEventListener("beforeunload", () =>
  chrome.runtime.sendMessage({ type: "consent", ask, allow: false }),
);
