const $ = (id) => document.getElementById(id);

function status(text, state) {
  $("text").textContent = text;
  $("msg").className = state || "";
}

chrome.storage.local.get("token").then(({ token }) => { if (token) $("token").value = token; });

$("show").onclick = () => {
  const shown = $("token").type === "text";
  $("token").type = shown ? "password" : "text";
  $("show").textContent = shown ? "Show" : "Hide";
};

$("save").onclick = async () => {
  await chrome.storage.local.set({ token: $("token").value.trim() });
  status("Saved. Checking the connection…");
  check();
};

function check() {
  chrome.runtime.sendMessage({ type: "health" }, (r) => {
    if (r && r.ok) status("Pipeline is running and the token is correct.", "ok");
    else if (r && r.reason === "token") status("Pipeline is running, but the token is wrong.", "bad");
    else status("Pipeline not reachable on 127.0.0.1:8765. Is the Mac service running?", "bad");
  });
}

$("test").onclick = () => { status("Checking…"); check(); };
