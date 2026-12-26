import { useEffect, useState } from 'react';

export function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec} 秒`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

export function useElapsed(started, finished, running) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || !started) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, started]);

  if (!started) return '';
  const startMs = Date.parse(started);
  if (!Number.isFinite(startMs)) return '';
  const endMs = running ? now : (finished ? Date.parse(finished) : NaN);
  if (!Number.isFinite(endMs) || endMs < startMs) return '';
  return formatElapsed(endMs - startMs);
}
