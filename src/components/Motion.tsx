import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Lightweight, dependency-free AnimateUI-inspired primitives
 * (adapted from animate-ui/primitives/effects/highlight.tsx & sliding counters).
 */

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animates the first number found in `text` (keeps prefix/suffix, separators and decimals). */
export const AnimatedNumberText: React.FC<{ text: string; duration?: number }> = ({
  text,
  duration = 350,
}) => {
  const [display, setDisplay] = useState(text);
  const prevRef = useRef<number>(0);

  useEffect(() => {
    const m = text.match(/-?\d[\d,]*(\.\d+)?/);
    if (!m || prefersReducedMotion()) {
      setDisplay(text);
      return;
    }
    const raw = m[0];
    const target = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(target)) {
      setDisplay(text);
      return;
    }
    const decimals = raw.includes('.') ? raw.length - raw.indexOf('.') - 1 : 0;
    const useCommas = raw.includes(',');
    const idx = m.index ?? 0;
    const prefix = text.slice(0, idx);
    const suffix = text.slice(idx + raw.length);
    const from = prevRef.current;
    const start = performance.now();
    let frame = 0;

    const fmt = (v: number) =>
      v.toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        useGrouping: useCommas,
      });

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const v = from + (target - from) * eased;
      setDisplay(prefix + fmt(t >= 1 ? target : v) + suffix);
      if (t < 1) frame = requestAnimationFrame(tick);
      else prevRef.current = target;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, duration]);

  return <>{display}</>;
};

/** Fade/slide-up wrapper; re-triggers when `triggerKey` changes. */
export const FadeIn: React.FC<{
  children: React.ReactNode;
  triggerKey?: string | number;
  delay?: number;
  className?: string;
}> = ({ children, triggerKey, delay = 0, className = '' }) => (
  <div
    key={triggerKey}
    className={`fade-in ${className}`}
    style={{ animationDelay: `${delay}ms` }}
  >
    {children}
  </div>
);

export interface HighlightBounds {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * AnimateUI-style parent Highlight hook:
 * Tracks both the active item (`[data-active="true"]`) and hovered items,
 * smoothly gliding the floating background pill with spring-like CSS transitions.
 */
export function useHighlightBounds(activeKey: string, deps: unknown[] = []) {
  const containerRef = useRef<HTMLElement | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [bounds, setBounds] = useState<HighlightBounds | null>(null);

  const measureTarget = useCallback((key: string | null) => {
    const c = containerRef.current;
    if (!c) return;
    const selector = key ? `[data-highlight-key="${key}"]` : '[data-active="true"]';
    const el =
      c.querySelector<HTMLElement>(selector) ??
      c.querySelector<HTMLElement>('[data-active="true"]');
    if (el) {
      setBounds({
        top: el.offsetTop,
        left: el.offsetLeft,
        width: el.offsetWidth,
        height: el.offsetHeight,
      });
    }
  }, []);

  useLayoutEffect(() => {
    measureTarget(hoveredKey);
    const onResize = () => measureTarget(hoveredKey);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, hoveredKey, measureTarget, ...deps]);

  const onPointerLeave = useCallback(() => setHoveredKey(null), []);
  const getItemProps = useCallback(
    (key: string) => ({
      'data-highlight-key': key,
      onPointerEnter: () => setHoveredKey(key),
    }),
    []
  );

  return { containerRef, bounds, onPointerLeave, getItemProps };
}

/** Backwards-compatible alias */
export function useSlidingIndicator(activeKey: string, deps: unknown[] = []) {
  const { containerRef, bounds } = useHighlightBounds(activeKey, deps);
  return {
    containerRef,
    rect: bounds ? { left: bounds.left, width: bounds.width } : null,
  };
}
