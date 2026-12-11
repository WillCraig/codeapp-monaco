/**
 * Live typing test support (debug-only use, off by default).
 *
 * Measurement design (honest, and cheap when disabled):
 * - Sync mode: `window.__codeAppSyncMode` is "incremental" (default) or
 *   "legacy". The content-change listener in common.ts reads it on every
 *   edit, so Swift can flip modes at runtime via
 *   `window.setCodeAppSyncMode(mode)` with no reload. When live stats are
 *   off this is two cheap property/branch checks per keystroke and no
 *   `performance.now()` calls, no extra message fields and no rAF loop.
 * - When live stats are enabled the listener stamps
 *   `sentAt = performance.timeOrigin + performance.now()` at entry
 *   (a Date.now()-style epoch timestamp) and Swift compares its receipt
 *   wall-clock time against it, giving end-to-end JS-to-Swift latency.
 *   The JS listener duration itself (including `getValue()` and the
 *   offset maths in legacy mode) is recorded here in a rolling window.
 * - rAF gaps are counted here too, but only while enabled: a frame gap
 *   over 20 ms counts as slow. The loop only updates counters; it never
 *   touches the DOM. Swift polls `__codeAppLiveStatsSnapshot()` at most
 *   ~4x/sec to render the on-screen readout, so p50/p95 sorting happens
 *   at poll time, not per keystroke.
 */
export type CodeAppSyncMode = "incremental" | "legacy";

const MAX_LISTENER_SAMPLES = 200;
const SLOW_FRAME_MS = 20;

let syncMode: CodeAppSyncMode = "incremental";
let liveStatsEnabled = false;
let listenerSamples: number[] = [];
let slowFrames = 0;
let worstFrameGapMs = 0;
let frameCount = 0;
let rafRunning = false;
let lastFrameTime = 0;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function p95(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const index = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[index];
}

export function getCodeAppSyncMode(): CodeAppSyncMode {
  // window.__codeAppSyncMode is authoritative so that a direct assignment
  // (from Swift or a test script) takes effect on the next keystroke.
  const fromWindow = (window as any).__codeAppSyncMode;
  if (fromWindow === "legacy") return "legacy";
  if (fromWindow === "incremental") return "incremental";
  return syncMode;
}

export function setCodeAppSyncMode(mode: string): CodeAppSyncMode {
  syncMode = mode === "legacy" ? "legacy" : "incremental";
  (window as any).__codeAppSyncMode = syncMode;
  return syncMode;
}

export function isCodeAppLiveStatsEnabled(): boolean {
  return (window as any).__codeAppLiveStatsEnabled === true;
}

function frameLoop(now: number) {
  if (!liveStatsEnabled) {
    rafRunning = false;
    return;
  }
  if (lastFrameTime > 0) {
    const gap = now - lastFrameTime;
    frameCount += 1;
    if (gap > worstFrameGapMs) worstFrameGapMs = gap;
    if (gap > SLOW_FRAME_MS) slowFrames += 1;
  }
  lastFrameTime = now;
  requestAnimationFrame(frameLoop);
}

export function setCodeAppLiveStatsEnabled(enabled: boolean): boolean {
  liveStatsEnabled = enabled === true;
  (window as any).__codeAppLiveStatsEnabled = liveStatsEnabled;
  if (liveStatsEnabled && !rafRunning) {
    rafRunning = true;
    lastFrameTime = 0;
    requestAnimationFrame(frameLoop);
  }
  return liveStatsEnabled;
}

export function recordCodeAppListenerSample(durationMs: number) {
  if (!liveStatsEnabled) return;
  listenerSamples.push(durationMs);
  if (listenerSamples.length > MAX_LISTENER_SAMPLES) {
    listenerSamples.shift();
  }
}

export function resetCodeAppLiveStats() {
  listenerSamples = [];
  slowFrames = 0;
  worstFrameGapMs = 0;
  frameCount = 0;
  lastFrameTime = 0;
}

export function codeAppLiveStatsSnapshot(): string {
  const sorted = [...listenerSamples].sort((a, b) => a - b);
  return JSON.stringify({
    mode: getCodeAppSyncMode(),
    enabled: isCodeAppLiveStatsEnabled(),
    listenerMsLast: round3(
      listenerSamples.length === 0
        ? 0
        : listenerSamples[listenerSamples.length - 1]
    ),
    listenerMsP50: round3(median(sorted)),
    listenerMsP95: round3(p95(sorted)),
    listenerSamples: listenerSamples.length,
    slowFrames,
    worstFrameGapMs: round3(worstFrameGapMs),
    frames: frameCount,
  });
}
