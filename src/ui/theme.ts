// The colour theme: dark by default, light if the visitor chose it.
//
// The choice is remembered in localStorage. index.html has a small inline
// script that reads the same key and sets data-theme before the first paint,
// so the page never flashes in the wrong theme; this module takes over once
// React runs. tokens.css switches the colours on <html data-theme>, and the
// graphs take theirs from the theme passed down from App.

import { useCallback, useEffect, useState } from "react";

import { DEFAULT_THEME, THEME_STORAGE_KEY, themes, type Theme } from "./tokens.ts";

function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && Object.hasOwn(themes, value);
}

/** The stored theme, or DEFAULT_THEME if none is stored, it is invalid or storage is blocked. */
export function readStoredTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : DEFAULT_THEME;
  } catch {
    // Some private modes throw on any access to localStorage.
    return DEFAULT_THEME;
  }
}

/** Remembers the theme. If storage is blocked, it simply lasts until the page closes. */
function storeTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Nothing to do: the theme still applies to this page.
  }
}

/** Switches the page's colours, and the browser's own UI colour, to the theme. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset["theme"] = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themes[theme].background);
}

/** The current theme and a setter that applies and remembers a new one. */
export function useTheme(): readonly [Theme, (theme: Theme) => void] {
  const [theme, setThemeState] = useState(readStoredTheme);

  // Applies the theme after each render that changes it. On start this
  // repeats what index.html's script has normally done already (the two
  // accept the same values), which is harmless.
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    storeTheme(next);
    setThemeState(next);
  }, []);

  return [theme, setTheme];
}
