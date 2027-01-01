import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { WidgetSize, PhotosSettings } from '../types/widget';

export interface WidgetProps<S = Record<string, any>> {
  id: string;
  size: WidgetSize;
  settings: S;
  onSettings: (patch: Partial<S>) => void;
  preview?: boolean;
}

/**
 * Opens the photo picker and returns the Photos settings to apply, or null if the
 * user cancelled (or a folder had no images, so the current photos are kept).
 */
export async function choosePhotos(kind: 'folder' | 'photo'): Promise<Partial<PhotosSettings> | null> {
  const pick = await window.electronAPI?.openPhotoDialog(kind);
  if (!pick || pick.images.length === 0) return null;
  return { customImages: pick.images, source: pick.kind, sourceLabel: pick.label };
}

let covered = false;
const coveredListeners = new Set<() => void>();
window.electronAPI?.onCovered(value => {
  covered = value;
  document.documentElement.classList.toggle('covered', value);
  coveredListeners.forEach(notify => notify());
});
const subscribeCovered = (notify: () => void) => {
  coveredListeners.add(notify);
  return () => coveredListeners.delete(notify);
};

/** True while an app window hides the whole widget layer. Only drawing may stop then: timers must keep running. */
export const useCovered = () => useSyncExternalStore(subscribeCovered, () => covered);

/** The latest value, held still while the layer is covered, so nothing is redrawn that nobody can see. */
export function useWhileVisible<T>(value: T): T {
  const shown = useRef(value);
  if (!useCovered()) shown.current = value;
  return shown.current;
}

/** Re-render every `ms` milliseconds, aligned to the wall clock. */
export function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, ms - (Date.now() % ms));
    };
    timer = setTimeout(tick, ms - (Date.now() % ms));
    return () => clearTimeout(timer);
  }, [ms]);
  return useWhileVisible(now);
}

export interface ZonedTime {
  h: number;
  m: number;
  s: number;
  weekday: string;
  day: number;
  month: string;
  /** offset from local in hours, e.g. -9.5 */
  offsetHours: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz?: string) => {
  const key = tz || 'local';
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
    fmtCache.set(key, f);
  }
  return f;
};

export function zonedTime(date: Date, timeZone?: string): ZonedTime {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt(timeZone).formatToParts(date);
  } catch {
    parts = fmt().formatToParts(date);
  }
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  const h = parseInt(get('hour'), 10) % 24;
  const m = parseInt(get('minute'), 10);
  const s = parseInt(get('second'), 10);
  const zonedAsLocal = new Date(
    parseInt(get('year'), 10),
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(get('month')),
    parseInt(get('day'), 10),
    h,
    m,
    s
  );
  const offsetHours = Math.round(((zonedAsLocal.getTime() - date.getTime()) / 3600000) * 2) / 2;
  return { h, m, s, weekday: get('weekday'), day: parseInt(get('day'), 10), month: get('month'), offsetHours };
}

export const pad2 = (n: number) => n.toString().padStart(2, '0');

export function formatHM(t: { h: number; m: number }, use24h?: boolean) {
  if (use24h) return `${pad2(t.h)}:${pad2(t.m)}`;
  const h12 = t.h % 12 === 0 ? 12 : t.h % 12;
  return `${h12}:${pad2(t.m)}`;
}

export const ampm = (h: number) => (h < 12 ? 'AM' : 'PM');

export function formatBytes(bytes: number, digits = 1) {
  if (!bytes) return '0 GB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1000) return `${(gb / 1024).toFixed(digits)} TB`;
  return `${gb.toFixed(gb >= 100 ? 0 : digits)} GB`;
}

interface RingProps {
  value: number; // 0-1
  size: number;
  stroke?: number;
  color: string;
  track?: string;
  children?: React.ReactNode;
}

const RING_GLIDE: KeyframeAnimationOptions = { duration: 800, easing: 'cubic-bezier(0.3,0.8,0.3,1)' };

/** Milliseconds until a ring glide of `pixels` has less than a quarter of a pixel left to go. */
const glideEnd = (pixels: number) => {
  let u = 1; // parameter of the easing curve above
  const left = () => 1 - (2.4 * (1 - u) ** 2 * u + 3 * (1 - u) * u ** 2 + u ** 3);
  while (u > 0 && left() * pixels < 0.25) u -= 0.01;
  return 800 * (0.9 * (1 - u) ** 2 * u + 0.9 * (1 - u) * u ** 2 + u ** 3);
};

/** macOS Batteries-style progress ring */
export const Ring: React.FC<RingProps> = ({ value, size, stroke = 6, color, track, children }) => {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value || 0));

  const arc = useRef<SVGCircleElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const last = useRef(v);
  useLayoutEffect(() => {
    const from = last.current;
    last.current = v;
    const change = Math.abs(v - from);
    // Less than a tenth of a pixel: nothing to see
    if (change * c < 0.1) return;

    const low = Math.min(v, from);
    const offset = (x: number) => `${c * (1 - x)}`;
    if (change > low) {
      // The moving piece would stick out behind the start of the ring, so redraw the whole arc
      const glide = arc.current!.animate([{ strokeDashoffset: offset(from) }, { strokeDashoffset: offset(v) }], RING_GLIDE);
      return () => glide.cancel();
    }
    // The part that stays is drawn once; the GPU turns a piece just long enough to cover the change.
    // Animate nothing but the transform: any other property moves the work back to the page.
    const still = arc.current!;
    const piece = tip.current!;
    still.style.strokeDashoffset = offset(low);
    piece.querySelector('circle')!.style.strokeDasharray = `${change * c} ${c}`;
    piece.style.visibility = 'visible';
    const turn = (x: number) => `rotate(${(x - change) * 360 - 90}deg)`;
    const glide = piece.animate([{ transform: turn(from) }, { transform: turn(v) }], { ...RING_GLIDE, fill: 'forwards' });
    glide.onfinish = () => {
      still.style.strokeDashoffset = offset(v);
      piece.style.visibility = 'hidden';
    };
    // The slow tail is too small to see, but would cost as many frames as the rest
    const end = setTimeout(() => glide.finish(), glideEnd(change * c * window.devicePixelRatio));
    return () => {
      clearTimeout(end);
      glide.cancel();
      piece.style.visibility = 'hidden';
    };
  }, [v, c]);

  return (
    <div className="relative flex items-center justify-center flex-shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} stroke={track || 'rgb(var(--ink) / 0.12)'} />
        <circle
          ref={arc}
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          stroke={color}
          strokeLinecap="round"
          strokeDasharray={`${c} ${c}`}
          style={{ strokeDashoffset: c * (1 - v) }}
        />
      </svg>
      <div ref={tip} className="absolute inset-0" style={{ willChange: 'transform', visibility: 'hidden' }}>
        <svg width={size} height={size}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} stroke={color} strokeLinecap="round" />
        </svg>
      </div>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  );
};

/** Colour used by macOS for gauges: green → yellow → red as load increases */
export const loadColor = (v: number) => (v < 0.6 ? '#34C759' : v < 0.85 ? '#FF9F0A' : '#FF3B30');

export const WidgetTitle: React.FC<{ icon?: React.ReactNode; color?: string; children: React.ReactNode; right?: React.ReactNode }> = ({
  icon,
  color,
  children,
  right
}) => (
  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide" style={{ color }}>
    <span className="flex items-center gap-1">
      {icon}
      <span>{children}</span>
    </span>
    {right}
  </div>
);
