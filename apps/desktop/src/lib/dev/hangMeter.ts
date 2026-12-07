export type HangGap = { at: number; ms: number };
export type HangLongTask = { at: number; ms: number };
export type HangReport = {
  frames: number;
  maxGap: number;
  gaps: HangGap[];
  longTasks: HangLongTask[];
};

declare global {
  interface Window {
    __efPerf?: () => HangReport;
    __efPerfReset?: () => void;
  }
}

const GAP_MS = 50;
const KEEP = 200;

export function startHangMeter(): void {
  if (typeof window === "undefined" || window.__efPerf) return;

  let frames = 0;
  let maxGap = 0;
  let gaps: HangGap[] = [];
  let longTasks: HangLongTask[] = [];
  let last = performance.now();

  const tick = (now: number) => {
    const gap = now - last;
    last = now;
    frames += 1;
    if (gap > GAP_MS) {
      if (gap > maxGap) maxGap = gap;
      gaps.push({ at: Math.round(now), ms: Math.round(gap) });
      if (gaps.length > KEEP) gaps.shift();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // A hidden tab pauses requestAnimationFrame, which would read as one huge gap on return.
  document.addEventListener("visibilitychange", () => {
    last = performance.now();
  });

  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTasks.push({ at: Math.round(entry.startTime), ms: Math.round(entry.duration) });
        if (longTasks.length > KEEP) longTasks.shift();
      }
    });
    observer.observe({ type: "longtask", buffered: true });
  } catch {
    // Long task entries are not available in every webview.
  }

  window.__efPerf = () => ({ frames, maxGap: Math.round(maxGap), gaps: [...gaps], longTasks: [...longTasks] });
  window.__efPerfReset = () => {
    frames = 0;
    maxGap = 0;
    gaps = [];
    longTasks = [];
    last = performance.now();
  };
}
