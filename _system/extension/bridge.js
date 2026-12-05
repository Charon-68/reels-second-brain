// Reels -> Second Brain: bridge on the local Brain Map page (http://127.0.0.1:8765 only).
// The page posts {type: "brain-map:unsave-now"} after you remove a node or retry a photo post;
// this forwards it to the background worker so the job runs right away instead of at the next start.
window.addEventListener("message", (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  if (e.data && e.data.type === "brain-map:unsave-now") chrome.runtime.sendMessage({ type: "unsave-now" }).catch(() => {});
});
document.documentElement.dataset.reelsBrainExtension = chrome.runtime.getManifest().version;
