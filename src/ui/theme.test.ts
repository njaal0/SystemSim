import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyTheme, readStoredTheme, useTheme } from "./theme.ts";
import { THEME_STORAGE_KEY, themes } from "./tokens.ts";

/** A <meta name="theme-color"> like index.html's. */
function addThemeColourMeta(): HTMLMetaElement {
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = "#000000";
  document.head.append(meta);
  return meta;
}

describe("theme", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset["theme"];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.remove();
    });
  });

  describe("readStoredTheme", () => {
    it("is dark when nothing is stored", () => {
      expect(readStoredTheme()).toBe("dark");
    });

    it("returns a stored theme", () => {
      localStorage.setItem(THEME_STORAGE_KEY, "light");
      expect(readStoredTheme()).toBe("light");
    });

    it("ignores an invalid stored value", () => {
      for (const value of ["Light", "blue", "", "toString"]) {
        localStorage.setItem(THEME_STORAGE_KEY, value);
        expect(readStoredTheme(), value).toBe("dark");
      }
    });

    it("is dark when localStorage throws, as in some private modes", () => {
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new Error("SecurityError");
      });
      expect(readStoredTheme()).toBe("dark");
    });
  });

  describe("applyTheme", () => {
    it("sets data-theme on <html> and the theme-color to the theme's background", () => {
      const meta = addThemeColourMeta();

      applyTheme("light");
      expect(document.documentElement.dataset["theme"]).toBe("light");
      expect(meta.content).toBe(themes.light.background);

      applyTheme("dark");
      expect(document.documentElement.dataset["theme"]).toBe("dark");
      expect(meta.content).toBe(themes.dark.background);
    });

    it("works without a theme-color tag", () => {
      applyTheme("light");
      expect(document.documentElement.dataset["theme"]).toBe("light");
    });
  });

  describe("useTheme", () => {
    it("starts with the stored theme and applies it", () => {
      localStorage.setItem(THEME_STORAGE_KEY, "light");
      const { result } = renderHook(() => useTheme());

      expect(result.current[0]).toBe("light");
      expect(document.documentElement.dataset["theme"]).toBe("light");
    });

    it("applies and remembers a new theme", () => {
      const meta = addThemeColourMeta();
      const { result } = renderHook(() => useTheme());
      expect(result.current[0]).toBe("dark");

      act(() => {
        result.current[1]("light");
      });

      expect(result.current[0]).toBe("light");
      expect(document.documentElement.dataset["theme"]).toBe("light");
      expect(meta.content).toBe(themes.light.background);
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    });

    it("still switches when localStorage cannot be written", () => {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
      const { result } = renderHook(() => useTheme());

      act(() => {
        result.current[1]("light");
      });

      expect(result.current[0]).toBe("light");
      expect(document.documentElement.dataset["theme"]).toBe("light");
    });
  });
});
