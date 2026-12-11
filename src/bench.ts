import type * as monaco from "monaco-editor";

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

async function runKeystrokeBenchmarkOnce(
  keystrokes: number,
  intervalMs: number,
  mode: "incremental" | "legacy" = "incremental"
): Promise<void> {
  const ed: monaco.editor.IStandaloneCodeEditor | undefined = window.editor;
  const model = ed?.getModel();

  if (!ed || !model) {
    window.__codeAppBenchResult = { error: "no editor" };
    return;
  }

  ed.setPosition({
    lineNumber: Math.max(1, Math.floor(model.getLineCount() / 2)),
    column: 1,
  });
  ed.focus();

  let getValueMs = 0;
  let getValueCalls = 0;
  let postMessageCalls = 0;
  let postMessageMs = 0;
  let payloadChars = 0;
  const triggerMs: number[] = [];

  const previousHook = window.__codeAppBenchHook;

  window.__codeAppBenchHook = {
    post(message, send) {
      message.sentAt = performance.timeOrigin + performance.now();
      if (mode === "legacy") {
        const getValueStart = performance.now();
        try {
          message.currentContent = ed.getValue();
        } finally {
          getValueMs += performance.now() - getValueStart;
          getValueCalls += 1;
        }
        delete message.incremental;
      } else {
        // The benchmark mode is authoritative while it runs, even if the
        // live sync-mode toggle is in legacy: an incremental run must
        // never leak a full-text payload into Swift.
        delete message.currentContent;
        delete message.startOffset;
        delete message.endOffset;
        message.incremental = true;
      }
      payloadChars +=
        typeof message.currentContent === "string"
          ? message.currentContent.length
          : 0;
      postMessageCalls += 1;
      const postMessageStart = performance.now();
      try {
        send();
      } finally {
        postMessageMs += performance.now() - postMessageStart;
      }
    },
  };

  try {
    for (let i = 0; i < keystrokes; i++) {
      const t0 = performance.now();
      ed.trigger("bench", "type", { text: "a" });
      triggerMs.push(performance.now() - t0);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), intervalMs);
      });
    }
  } finally {
    window.__codeAppBenchHook = previousHook;
  }

  const sortedTriggerMs = [...triggerMs].sort((a, b) => a - b);
  const triggerMsMedian = median(sortedTriggerMs);
  const triggerMsP95 = p95(sortedTriggerMs);
  const triggerMsMean =
    triggerMs.length === 0
      ? 0
      : triggerMs.reduce((sum, value) => sum + value, 0) / triggerMs.length;

  window.__codeAppBenchResult = {
    modelChars: round3(model.getValueLength()),
    mode,
    keystrokes,
    triggerMsMedian: round3(triggerMsMedian),
    triggerMsP95: round3(triggerMsP95),
    triggerMsMean: round3(triggerMsMean),
    getValueMsPerKey: round3(keystrokes > 0 ? getValueMs / keystrokes : 0),
    postMessageMsPerKey: round3(
      postMessageCalls > 0 && keystrokes > 0 ? postMessageMs / keystrokes : 0
    ),
    payloadCharsPerKey: round3(
      keystrokes > 0 ? payloadChars / keystrokes : 0
    ),
    getValueCallsPerKey: round3(
      keystrokes > 0 ? getValueCalls / keystrokes : 0
    ),
    bridgeMsPerKey: round3(
      keystrokes > 0 ? (getValueMs + postMessageMs) / keystrokes : 0
    ),
  };
}

// Runs are serialised: if a new run were started while an earlier one was
// still awaiting its final timer, the two runs would share the global bench
// hook and the earlier run's cleanup would remove the later run's hook, so
// some keystrokes would be posted without it.
let benchmarkQueue: Promise<void> = Promise.resolve();
let activeBenchmarks = 0;

export function runKeystrokeBenchmark(
  keystrokes: number,
  intervalMs: number,
  mode: "incremental" | "legacy" = "incremental"
): Promise<void> {
  activeBenchmarks += 1;
  (window as any).__codeAppBenchBusy = true;
  const run = benchmarkQueue.then(() =>
    runKeystrokeBenchmarkOnce(keystrokes, intervalMs, mode)
  );
  benchmarkQueue = run
    .catch(() => undefined)
    .then(() => {
      activeBenchmarks -= 1;
      (window as any).__codeAppBenchBusy = activeBenchmarks > 0;
    });
  return run;
}
