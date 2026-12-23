import { useEffect, useRef, useState, type RefObject } from "react";

// Prerender enough for a wide studio, then update a few tiles ahead of scrolling.
const initialItems = 24;
const batch = 6;

export function useDesignWindow(viewport: RefObject<HTMLDivElement | null>, count: number) {
  const track = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: initialItems });
  const [focus, setFocus] = useState(-1);
  useEffect(() => {
    if (count <= initialItems) return;
    const row = track.current!;
    const scroller = viewport.current!;
    let step: number;
    function update() {
      if (!step) return;
      const bounds = scroller.getBoundingClientRect();
      const left = bounds.left - row.getBoundingClientRect().left;
      // Advance in groups so scrolling a pixel doesn't rerender the strip.
      const start = Math.max(0, Math.floor(left / (step * batch)) - 1) * batch;
      const end = Math.max(
        initialItems,
        (Math.ceil((left + bounds.width) / (step * batch)) + 1) * batch,
      );
      setRange((old) => (old.start === start && old.end === end ? old : { start, end }));
    }
    const measure = () => {
      const gap = parseFloat(getComputedStyle(row).columnGap);
      step = (row.getBoundingClientRect().width + gap) / count;
      update();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(row);
    scroller.addEventListener("scroll", update, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [viewport, count]);

  const first = count <= initialItems ? 0 : Math.min(range.start, count - initialItems);
  const last = Math.min(count, range.end);
  const indices = Array.from({ length: last - first }, (_, i) => first + i);
  // Preserve the focused button and both Tab destinations after a wheel/scrollbar jump.
  if (focus >= 0 && focus < count) {
    for (let i = Math.max(0, focus - 1); i <= Math.min(count - 1, focus + 1); i++) {
      if (i < first || i >= last) indices.push(i);
    }
    indices.sort((a, b) => a - b);
  }
  return { track, indices, setFocus };
}
