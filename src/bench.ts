import type * as monaco from "monaco-editor";

interface BenchMessage {
  Event?: string;
  currentContent: string | undefined;
  incremental?: boolean;
  sentAt?: number;
}

interface ToggleMessageHandler {
  postMessage(this: unknown, message: BenchMessage): void;
}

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

export async function runKeystrokeBenchmark(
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

  const originalGetValue = ed.getValue;
  const wrappedGetValue = function (
    this: unknown,
    ...args: Parameters<typeof ed.getValue>
  ): ReturnType<typeof ed.getValue> {
    const start = performance.now();
    try {
      return originalGetValue.apply(this, args);
    } finally {
      getValueMs += performance.now() - start;
      getValueCalls += 1;
    }
  };

  const toggleMessageHandler = (window as any).webkit?.messageHandlers
    ?.toggleMessageHandler as ToggleMessageHandler | undefined;
  const originalPostMessage = toggleMessageHandler?.postMessage;

  const wrappedPostMessage = function (
    this: unknown,
    message: BenchMessage
  ): void {
    if (!originalPostMessage) {
      return;
    }
    if (
      !message ||
      typeof message !== "object" ||
      message.Event !== "Content changed"
    ) {
      originalPostMessage.call(this, message);
      return;
    }
    message.sentAt = performance.timeOrigin + performance.now();
    if (mode === "legacy") {
      message.currentContent = ed.getValue();
      delete message.incremental;
    }
    postMessageCalls += 1;
    payloadChars += typeof message.currentContent === "string" ? message.currentContent.length : 0;
    const start = performance.now();
    try {
      originalPostMessage.call(this, message);
    } finally {
      postMessageMs += performance.now() - start;
    }
  };

  try {
    ed.getValue = wrappedGetValue;

    if (toggleMessageHandler && originalPostMessage) {
      try {
        toggleMessageHandler.postMessage = wrappedPostMessage;
        if (toggleMessageHandler.postMessage !== wrappedPostMessage) {
          throw new TypeError("Failed to assign postMessage");
        }
      } catch {
        try {
          Object.defineProperty(toggleMessageHandler, "postMessage", {
            configurable: true,
            writable: true,
            value: wrappedPostMessage,
          });
        } catch {
          // Ignore: leave the original handler in place.
        }
      }
    }

    for (let i = 0; i < keystrokes; i++) {
      const t0 = performance.now();
      ed.trigger("bench", "type", { text: "a" });
      triggerMs.push(performance.now() - t0);
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), intervalMs);
      });
    }
  } finally {
    try {
      ed.getValue = originalGetValue;
    } catch {
      // Ignore: restoration is best effort.
    }

    if (toggleMessageHandler && originalPostMessage) {
      try {
        toggleMessageHandler.postMessage = originalPostMessage;
        if (toggleMessageHandler.postMessage !== originalPostMessage) {
          throw new TypeError("Failed to restore postMessage");
        }
      } catch {
        try {
          Object.defineProperty(toggleMessageHandler, "postMessage", {
            configurable: true,
            writable: true,
            value: originalPostMessage,
          });
        } catch {
          // Ignore: restoration is best effort.
        }
      }
    }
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
  };
}
