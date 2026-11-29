interface Point {
  x: number;
  y: number;
}

const arrowSteps = new Map<string, Point>([
  ["ArrowLeft", { x: -16, y: 0 }],
  ["ArrowRight", { x: 16, y: 0 }],
  ["ArrowUp", { x: 0, y: -16 }],
  ["ArrowDown", { x: 0, y: 16 }],
]);

export function makePanelDraggable(panel: HTMLElement, handle: HTMLElement) {
  const viewport = window.visualViewport;
  const header = handle.parentElement ?? handle;
  let position: Point | undefined;
  let drag: { id: number; offset: Point } | undefined;

  function windowBounds() {
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? document.documentElement.clientWidth;
    const height = viewport?.height ?? document.documentElement.clientHeight;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }

  function moveTo(x: number, y: number) {
    const visible = windowBounds();
    panel.classList.add("is-floating");
    panel.style.maxWidth = `${visible.width}px`;
    panel.style.maxHeight = `${visible.height}px`;
    const bounds = panel.getBoundingClientRect();
    position = {
      x: Math.max(visible.left, Math.min(x, visible.right - bounds.width)),
      y: Math.max(visible.top, Math.min(y, visible.bottom - bounds.height)),
    };
    panel.style.left = `${position.x}px`;
    panel.style.top = `${position.y}px`;
  }

  function keepInViewport() {
    if (panel.hidden) return;
    if (position) {
      moveTo(position.x, position.y);
      return;
    }

    const visible = windowBounds();
    const dock = panel.getBoundingClientRect();
    if (
      dock.left < visible.left ||
      dock.right > visible.right ||
      dock.top < visible.top ||
      dock.bottom > visible.bottom ||
      panel.clientHeight < header.offsetHeight
    ) {
      moveTo(dock.left, dock.top);
    }
  }

  handle.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    const { left, top } = panel.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      offset: { x: event.clientX - left, y: event.clientY - top },
    };
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
  });

  handle.addEventListener("pointermove", (event) => {
    if (drag?.id === event.pointerId) {
      moveTo(event.clientX - drag.offset.x, event.clientY - drag.offset.y);
    }
  });

  handle.addEventListener("lostpointercapture", (event) => {
    if (drag?.id === event.pointerId) drag = undefined;
  });

  handle.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && position) {
      event.preventDefault();
      event.stopPropagation();
      if (drag) handle.releasePointerCapture(drag.id);
      drag = undefined;
      position = undefined;
      panel.classList.remove("is-floating");
      for (const property of ["left", "top", "max-width", "max-height"]) {
        panel.style.removeProperty(property);
      }
      keepInViewport();
      return;
    }

    const step = arrowSteps.get(event.key);
    if (!step) return;
    event.preventDefault();
    const { left, top } = panel.getBoundingClientRect();
    moveTo(left + step.x, top + step.y);
  });

  window.addEventListener("resize", keepInViewport);
  viewport?.addEventListener("resize", keepInViewport);
  viewport?.addEventListener("scroll", keepInViewport);
  new ResizeObserver(keepInViewport).observe(panel);
}
