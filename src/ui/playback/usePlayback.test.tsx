import { act, renderHook } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getScenario } from "../../scenarios/index.ts";
import { usePlayback } from "./usePlayback.ts";

const coldCache = getScenario("cold-cache")?.data;

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function strictMode({ children }: { children: ReactNode }) {
  return <StrictMode>{children}</StrictMode>;
}

describe("usePlayback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts ready with an initial scenario, and idle without one", () => {
    expect(renderHook(() => usePlayback(coldCache)).result.current.state.status).toBe("ready");
    expect(renderHook(() => usePlayback()).result.current.state.status).toBe("idle");
  });

  it("advances 3 ticks per second at 1x", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.play();
    });
    advance(1000);

    expect(result.current.state.history).toHaveLength(3);
    expect(result.current.state.simState?.tick).toBe(3);
  });

  it.each([2, 4, 8] as const)("advances %i times as many ticks at %ix", (speed) => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.setSpeed(speed);
      result.current.play();
    });
    advance(1000);

    expect(result.current.state.history).toHaveLength(3 * speed);
  });

  it("advances nothing while paused", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.play();
    });
    advance(1000);
    act(() => {
      result.current.pause();
    });
    advance(5000);

    expect(result.current.state.status).toBe("paused");
    expect(result.current.state.history).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("advances nothing before play", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    advance(5000);

    expect(result.current.state.history).toHaveLength(0);
  });

  it("steps one tick by hand", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.stepOnce();
    });

    expect(result.current.state.history).toHaveLength(1);
  });

  it("stops at finished and clears the timer", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    const duration = result.current.state.scenario?.durationTicks ?? 0;
    act(() => {
      result.current.setSpeed(8);
      result.current.play();
    });
    advance(60_000);

    expect(result.current.state.status).toBe("finished");
    expect(result.current.state.history).toHaveLength(duration);
    expect(result.current.state.error).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer on unmount", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const { result, unmount } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.play();
    });
    advance(1000);
    clearSpy.mockClear();

    unmount();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    clearSpy.mockRestore();
  });

  it("reset while playing stops the timer", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.play();
    });
    advance(1000);
    act(() => {
      result.current.reset();
    });

    expect(result.current.state.status).toBe("ready");
    expect(vi.getTimerCount()).toBe(0);
    advance(5000);
    expect(result.current.state.history).toHaveLength(0);
  });

  it("a speed change while playing keeps one timer and uses the new speed", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.play();
    });
    advance(1000);
    act(() => {
      result.current.setSpeed(4);
    });

    expect(vi.getTimerCount()).toBe(1);
    advance(1000);
    expect(result.current.state.history).toHaveLength(3 + 3 * 4);
  });

  it("choose while paused does not advance; the next stepOnce applies it", () => {
    const { result } = renderHook(() => usePlayback(getScenario("growing-pains")?.data));
    act(() => {
      result.current.stepOnce();
      result.current.choose("addDatabaseIndex");
    });

    expect(result.current.state.simState?.tick).toBe(1);
    expect(result.current.state.pendingActions).toHaveLength(1);

    act(() => {
      result.current.stepOnce();
    });
    expect(result.current.state.events).toContainEqual(expect.objectContaining({ tick: 1, kind: "choice" }));
    expect(result.current.state.pendingActions).toEqual([]);
  });

  it("choose while playing applies on the next timer firing, without an extra step", () => {
    const { result } = renderHook(() => usePlayback(getScenario("growing-pains")?.data));
    act(() => {
      result.current.play();
    });
    advance(1000);
    act(() => {
      result.current.choose("addDatabaseIndex");
    });
    expect(result.current.state.simState?.tick).toBe(3);

    advance(1000);
    expect(result.current.state.simState?.tick).toBe(6);
    expect(result.current.state.events).toContainEqual(expect.objectContaining({ tick: 3, kind: "choice" }));
  });

  it("runs one timer under StrictMode", () => {
    const { result } = renderHook(() => usePlayback(coldCache), { wrapper: strictMode });
    act(() => {
      result.current.play();
    });

    expect(vi.getTimerCount()).toBe(1);
    advance(1000);
    expect(result.current.state.history).toHaveLength(3);
  });

  it("loads a new scenario from tick 0", () => {
    const { result } = renderHook(() => usePlayback(coldCache));
    act(() => {
      result.current.play();
    });
    advance(1000);
    act(() => {
      result.current.load(getScenario("growing-pains")?.data);
    });

    expect(result.current.state.scenario?.id).toBe("growing-pains");
    expect(result.current.state.status).toBe("ready");
    expect(result.current.state.history).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
