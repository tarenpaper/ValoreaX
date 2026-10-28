import { useEffect, useRef, useState } from "react";

/** Shared timing for data that moves to new values: quick, decelerating, never bouncing. */
export const MORPH_MS = 420;
export const easeOut = (t: number) => 1 - (1 - t) ** 4;
export const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Glides numbers from what was last shown to new targets whenever `signature` changes, and
 * returns the in-between values to draw. Each target carries a key; a key with nothing shown
 * before starts from `enter(target)`. Between changes, and under reduced motion, it returns the
 * targets unchanged.
 */
export function useMorph<T extends number[]>(
  targets: Array<{ key: string; value: T }>,
  signature: string,
  enter: (value: T) => T = value => value,
) {
  const shown = useRef(new Map<string, T>());
  const lastSignature = useRef(signature);
  const anim = useRef<{ from: Map<string, T>; start: number } | null>(null);
  const [, setFrame] = useState(0);
  if (signature !== lastSignature.current) {
    lastSignature.current = signature;
    anim.current = shown.current.size && !reducedMotion() ? { from: new Map(shown.current), start: performance.now() } : null;
  }
  useEffect(() => {
    if (!anim.current) return;
    let raf = 0;
    const step = () => {
      if (anim.current && performance.now() - anim.current.start >= MORPH_MS) anim.current = null;
      setFrame(frame => frame + 1);
      if (anim.current) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    // Browsers pause frames in hidden tabs; this lands the final values regardless.
    const settle = window.setTimeout(() => { anim.current = null; setFrame(frame => frame + 1); }, MORPH_MS + 80);
    return () => { cancelAnimationFrame(raf); window.clearTimeout(settle); };
  }, [signature]);
  const t = anim.current ? easeOut(Math.min(1, (performance.now() - anim.current.start) / MORPH_MS)) : 1;
  const values = new Map<string, T>();
  for (const { key, value } of targets) {
    // At rest the targets pass through untouched, so callers can cache work built on them.
    const from = anim.current ? anim.current.from.get(key) ?? enter(value) : value;
    values.set(key, (anim.current && from.length === value.length ? value.map((v, i) => from[i] + (v - from[i]) * t) : value) as T);
  }
  shown.current = values;
  return { values, morphing: anim.current !== null };
}
