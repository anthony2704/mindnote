// This classic entry point can be registered as a persistent content script.
// All implementation stays in the extension's isolated world.
(() => {
  import(chrome.runtime.getURL('content/main.js'))
    .then(module => module.mountPageTools())
    .catch(() => { /* A tab can outlive an extension reload; the next reload recovers. */ });
})();
