// Launch bench probe, injected before the page's own scripts. It reports, in
// epoch milliseconds, when the page started loading, when it first painted,
// and when the first library cards had painted (a task after the next frame,
// as the app's own launch log measured it).
(() => {
  const report = __REPORT_URL__;
  const at = () => performance.timeOrigin + performance.now();
  const marks = { navigationStart: performance.timeOrigin };
  const send = () =>
    fetch(report, { method: "POST", body: JSON.stringify(marks), mode: "no-cors" }).catch(() => {});
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      marks.domContentLoaded = at();
      send();
    },
    { once: true },
  );
  addEventListener("error", (e) => {
    marks.error = String(e.message ?? e);
    send();
  });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === "first-contentful-paint")
          marks.firstContentfulPaint = performance.timeOrigin + entry.startTime;
    }).observe({ type: "paint", buffered: true });
  } catch {}
  let done = false;
  const check = () => {
    if (done || !document.querySelector("[data-item-id]")) return;
    done = true;
    marks.cardsInDom = at();
    marks.cardCount = document.querySelectorAll("[data-item-id]").length;
    requestAnimationFrame(() =>
      setTimeout(() => {
        marks.cardsPainted = at();
        const imgs = [...document.querySelectorAll("[data-item-id] img")];
        marks.images = imgs.length;
        send();
        // Thumbnails can land after the cards; report when the visible ones have.
        const settle = () => {
          const pending = [...document.querySelectorAll("[data-item-id] img")].filter((img) => !img.complete);
          if (pending.length === 0) {
            marks.thumbnailsLoaded = at();
            send();
          } else setTimeout(settle, 16);
        };
        settle();
      }),
    );
  };
  new MutationObserver(check).observe(document, { childList: true, subtree: true });
})();
