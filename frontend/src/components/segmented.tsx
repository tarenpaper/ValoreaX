import { useLayoutEffect, useRef } from "react";

/**
 * A highlight that slides to the pressed button of a toggle group, so a change of view reads as
 * a move rather than a jump. The group sets `position: relative`; its buttons carry
 * `aria-pressed`. "pill" sits behind the button, "underline" under it. The first placement is
 * instant and only later moves animate, so nothing slides in from the corner on load.
 */
export function useSegmentIndicator<G extends HTMLElement>(active: unknown, variant: "pill" | "underline" = "pill") {
  const group = useRef<G>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const g = group.current, mark = indicator.current;
    if (!g || !mark) return;
    const place = () => {
      const pressed = g.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!pressed) { mark.style.opacity = "0"; return; }
      const underline = variant === "underline";
      mark.style.opacity = "1";
      mark.style.width = `${pressed.offsetWidth}px`;
      mark.style.height = underline ? "2px" : `${pressed.offsetHeight}px`;
      mark.style.transform = `translate(${pressed.offsetLeft}px, ${underline ? pressed.offsetTop + pressed.offsetHeight - 2 : pressed.offsetTop}px)`;
      // Enable the transition only after the first frame has been drawn in place.
      requestAnimationFrame(() => mark.classList.add("is-ready"));
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(g);
    return () => observer.disconnect();
  }, [active, variant]);
  return { group, indicator };
}
