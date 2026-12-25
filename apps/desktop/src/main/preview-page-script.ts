export const PREVIEW_PAGE_SCRIPT = `(() => {
  const tell = (message) => parent.postMessage({ iruddPreview: true, ...message }, "*");
  const root = () => document.scrollingElement || document.documentElement;
  const closeUp = { isOn: false, isZoomed: false };
  let turnedOver;
  let takesPulls = false;
  const tellPlace = (restoreId) => tell({
    kind: "place",
    scrollLeft: root().scrollLeft,
    scrollTop: root().scrollTop,
    height: root().scrollHeight,
    ...(restoreId === undefined ? {} : { restoreId }),
  });
  const tellPlaceNow = () => tellPlace();
  const describe = (element) => {
    if (!element || element === document.documentElement || element === document.body) {
      return undefined;
    }
    const name = element.localName + (element.id ? "#" + element.id : "") +
      [...element.classList].slice(0, 3).map((item) => "." + item).join("");
    const text = (element.innerText || element.getAttribute("alt") || "").trim().slice(0, 200);
    return text ? name + ": " + text : name;
  };
  const canScroll = (element, left, top) => {
    const { overflowX, overflowY } = getComputedStyle(element);
    const room = (from, whole, part, by) => by < 0 ? from > 0 : from < whole - part - 1;
    return (
      (top !== 0 && /auto|scroll/.test(overflowY) &&
        room(element.scrollTop, element.scrollHeight, element.clientHeight, top)) ||
      (left !== 0 && /auto|scroll/.test(overflowX) &&
        room(element.scrollLeft, element.scrollWidth, element.clientWidth, left))
    );
  };
  const scrollerFor = (left, top) => {
    let element = closeUp.isZoomed && turnedOver instanceof Element ? turnedOver : null;
    while (element && element !== root() && !canScroll(element, left, top)) {
      element = element.parentElement;
    }
    return element || root();
  };
  let followed = [];
  const pathOf = (element) => {
    const steps = [];
    for (let at = element; at && at.parentElement; at = at.parentElement) {
      steps.unshift([...at.parentElement.children].indexOf(at));
    }
    return steps.join("/");
  };
  const elementAt = (path) => {
    let element = document.documentElement;
    for (const step of path === "" ? [] : path.split("/")) {
      const next = element.children[Number(step)];
      if (!next) break;
      element = next;
    }
    return element;
  };
  const boxOf = (element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { left: left + root().scrollLeft, top: top + root().scrollTop, width, height };
  };
  const tellBoxes = () => {
    if (followed.length > 0) {
      tell({ kind: "boxes", boxes: followed.map((path) => ({ path, ...boxOf(elementAt(path)) })) });
    }
  };
  const laidOut = new ResizeObserver(tellBoxes);
  addEventListener("load", tellBoxes);
  addEventListener("resize", tellBoxes);
  addEventListener("scroll", (event) => {
    if (event.target !== document) tellBoxes();
  }, { passive: true, capture: true });
  addEventListener("scroll", tellPlaceNow, { passive: true, capture: true });
  addEventListener("resize", tellPlaceNow);
  addEventListener("load", tellPlaceNow);
  addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey) {
      if (closeUp.isOn && event.defaultPrevented) return;
      event.preventDefault();
      tell({ kind: "zoom", deltaY: event.deltaY, x: event.clientX, y: event.clientY });
    } else if (takesPulls && event.altKey) {
      event.preventDefault();
      const { deltaMode, deltaX, deltaY, wheelDeltaX, wheelDeltaY } = event;
      tell({ kind: "pull", deltaMode, deltaX, deltaY, wheelDeltaX, wheelDeltaY });
    } else if (closeUp.isZoomed && !event.defaultPrevented) {
      event.preventDefault();
      turnedOver = event.target;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 30;
      const [across, down] = event.shiftKey && !event.deltaX
        ? [event.deltaY, 0]
        : [event.deltaX, event.deltaY];
      tell({ kind: "wheel", deltaX: across * unit, deltaY: down * unit });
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
      tellPlace(event.data.restoreId);
    }
    if (event.data.kind === "pulls") {
      takesPulls = event.data.isTaken === true;
    }
    if (event.data.kind === "scrollBy") {
      scrollerFor(event.data.left, event.data.top).scrollBy(event.data.left, event.data.top);
    }
    if (event.data.kind === "follow") {
      followed = event.data.paths;
      laidOut.disconnect();
      laidOut.observe(document.documentElement);
      followed.forEach((path) => laidOut.observe(elementAt(path)));
      tellBoxes();
    }
    if (event.data.kind === "closeUp") Object.assign(closeUp, event.data.closeUp);
    if (event.data.kind === "describe") {
      const element =
        document.elementFromPoint(event.data.x, event.data.y) || document.documentElement;
      tell({
        kind: "described",
        id: event.data.id,
        element: describe(element),
        path: pathOf(element),
        ...boxOf(element),
      });
    }
  });
  document.addEventListener("DOMContentLoaded", tellPlaceNow);
})();`;
