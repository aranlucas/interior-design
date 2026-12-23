// Controls, resize observers, and texture loads can all invalidate the same frame.
export function sceneRender(draw: () => void) {
  let frame: number | undefined;
  const render = () => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      draw();
    });
  };
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  return { render, cancel };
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
