import { useEffect, useState } from "react";

/**
 * Frames per second and the slowest frame in each half-second window, measured
 * with requestAnimationFrame. It updates React state twice a second, not every
 * frame, so the meter itself doesn't cost frames.
 */
export function FpsMeter() {
  const [stats, setStats] = useState({ fps: 0, worst: 0 });

  useEffect(() => {
    let frame = 0;
    let frames = 0;
    let worst = 0;
    let windowStart = performance.now();
    let last = windowStart;
    const tick = (now: number) => {
      frames++;
      worst = Math.max(worst, now - last);
      last = now;
      if (now - windowStart >= 500) {
        setStats({ fps: Math.round((frames * 1000) / (now - windowStart)), worst: Math.round(worst) });
        frames = 0;
        worst = 0;
        windowStart = now;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const color = stats.fps >= 55 ? "text-emerald-600" : stats.fps >= 40 ? "text-amber-600" : "text-rose-600";
  return (
    <span className="inline-flex items-baseline gap-1.5 font-mono text-xs text-slate-500" title="Measured with requestAnimationFrame">
      <span className={`text-base font-semibold tabular-nums ${color}`}>{stats.fps}</span> FPS
      <span className="text-slate-400">· slowest frame {stats.worst} ms</span>
    </span>
  );
}
