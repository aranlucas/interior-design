import { WebGLRenderer } from "three";

/** Mount a canvas in `element`. Throws when WebGL is unavailable. */
export function mountRenderer(element: HTMLElement, onLost: () => void) {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor("#eeede9");
  element.appendChild(renderer.domElement);
  const lost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  renderer.domElement.addEventListener("webglcontextlost", lost);
  const unmount = () => {
    renderer.domElement.removeEventListener("webglcontextlost", lost);
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  };
  return { renderer, unmount };
}

// Controls, resize observers, and texture loads can all invalidate the same frame.
export function sceneRender(draw: () => void) {
  let frame: number | undefined;
  let partial: ReturnType<typeof setTimeout> | undefined;
  const clearPartial = () => {
    if (partial !== undefined) clearTimeout(partial);
    partial = undefined;
  };
  const render = () => {
    clearPartial();
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      draw();
    });
  };
  // Give nearby photo arrivals two frames at 60 Hz to share a draw. Neither
  // a slow request nor repeated partial updates can postpone the first one.
  const renderPartial = () => {
    if (frame === undefined) partial ??= setTimeout(render, 32);
  };
  const cancel = () => {
    clearPartial();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  return { render, renderPartial, cancel };
}

// ResizeObserver delivers an initial entry even when the canvas already fits.
// On tab restore redraw the existing camera instead of resetting its zoom.
export function observeSceneSize(
  element: HTMLElement,
  resize: (width: number, height: number) => void,
  render: () => void,
) {
  let width = 0,
    height = 0,
    hidden = false;
  function measure(rect: DOMRectReadOnly) {
    if (!rect.width || !rect.height) {
      hidden = true;
      return;
    }
    if (width !== rect.width || height !== rect.height) {
      width = rect.width;
      height = rect.height;
      resize(width, height);
    } else if (hidden) render();
    hidden = false;
  }
  const observer = new ResizeObserver(([entry]) => measure(entry.contentRect));
  observer.observe(element);
  measure(element.getBoundingClientRect());
  return observer;
}
