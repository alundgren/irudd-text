export const PREVIEW_PAGE_SCRIPT = `(() => {
  const tell = (message) => parent.postMessage({ iruddPreview: true, ...message }, "*");
  const root = () => document.scrollingElement || document.documentElement;
  const tellPlace = () => tell({
    kind: "place",
    scrollLeft: root().scrollLeft,
    scrollTop: root().scrollTop,
    height: root().scrollHeight,
  });
  const describe = (element) => {
    if (!element || element === document.documentElement || element === document.body) {
      return undefined;
    }
    const name = element.localName + (element.id ? "#" + element.id : "") +
      [...element.classList].slice(0, 3).map((item) => "." + item).join("");
    const text = (element.innerText || element.getAttribute("alt") || "").trim().slice(0, 200);
    return text ? name + ": " + text : name;
  };
  addEventListener("scroll", tellPlace, { passive: true, capture: true });
  addEventListener("resize", tellPlace);
  addEventListener("load", tellPlace);
  addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      tell({ kind: "zoom", deltaY: event.deltaY });
    }
  }, { passive: false });
  addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest("a[href]");
    if (link && !link.href.startsWith(location.origin) && /^(https?|mailto):/.test(link.href)) {
      event.preventDefault();
      if (event.isTrusted) tell({ kind: "link", url: link.href });
    }
  }, true);
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) tell({ kind: "escape" });
  });
  addEventListener("pointerdown", () => tell({ kind: "touched" }), true);
  addEventListener("message", (event) => {
    if (event.source !== parent || !event.data) return;
    if (event.data.kind === "scrollTo") {
      root().scrollTo(event.data.left, event.data.top);
      tellPlace();
    }
    if (event.data.kind === "scrollBy") root().scrollBy(0, event.data.top);
    if (event.data.kind === "describe") {
      tell({
        kind: "described",
        id: event.data.id,
        element: describe(document.elementFromPoint(event.data.x, event.data.y)),
      });
    }
  });
  document.addEventListener("DOMContentLoaded", tellPlace);
})();`;
