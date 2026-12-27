/** Run now and then every `ms`, but only while the tab is on screen (and once more when it comes back). Returns the clean-up. */
export function poll(fn: () => void, ms: number): () => void {
  const run = () => { if (document.visibilityState === "visible") fn(); };
  fn();
  const t = setInterval(run, ms);
  document.addEventListener("visibilitychange", run);
  return () => { clearInterval(t); document.removeEventListener("visibilitychange", run); };
}
