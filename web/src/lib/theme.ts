import { useCallback, useEffect, useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark";
export type DarkPalette = "graphite" | "slate";

export const DEFAULT_DARK_PALETTE: DarkPalette = "graphite";

// index.html reads the same keys before first paint. Keep the two in step.
const THEME_STORAGE_KEY = "ors-theme";
const LEGACY_THEME_STORAGE_KEY = "mfm-theme";
const DARK_PALETTE_STORAGE_KEY = "ors-dark-palette";

export function getStoredTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const stored =
      window.localStorage.getItem(THEME_STORAGE_KEY) ||
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  } catch {
    return "dark";
  }
}

export function getStoredDarkPalette(): DarkPalette {
  if (typeof window === "undefined") return DEFAULT_DARK_PALETTE;
  try {
    return window.localStorage.getItem(DARK_PALETTE_STORAGE_KEY) === "slate"
      ? "slate"
      : DEFAULT_DARK_PALETTE;
  } catch {
    return DEFAULT_DARK_PALETTE;
  }
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function setThemeDom(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function setDarkPaletteDom(palette: DarkPalette): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.darkPalette = palette;
}

export function applyTheme(theme: ThemeMode): void {
  setThemeDom(theme);
  store(THEME_STORAGE_KEY, theme);
}

export function applyDarkPalette(palette: DarkPalette): void {
  setDarkPaletteDom(palette);
  store(DARK_PALETTE_STORAGE_KEY, palette);
}

// One shared value, so the header button and the Settings page never disagree.
let current: { theme: ThemeMode; darkPalette: DarkPalette } | null = null;
const listeners = new Set<() => void>();

function getSnapshot() {
  if (!current) {
    current = { theme: getStoredTheme(), darkPalette: getStoredDarkPalette() };
  }
  return current;
}

function update(next: Partial<{ theme: ThemeMode; darkPalette: DarkPalette }>): void {
  current = { ...getSnapshot(), ...next };
  applyTheme(current.theme);
  applyDarkPalette(current.darkPalette);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTheme(): {
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
  darkPalette: DarkPalette;
  setDarkPalette: (next: DarkPalette) => void;
} {
  const { theme, darkPalette } = useSyncExternalStore(subscribe, getSnapshot);

  useEffect(() => {
    setThemeDom(theme);
    setDarkPaletteDom(darkPalette);
  }, [theme, darkPalette]);

  const setTheme = useCallback((next: ThemeMode) => update({ theme: next }), []);
  const toggleTheme = useCallback(
    () => update({ theme: getSnapshot().theme === "dark" ? "light" : "dark" }),
    []
  );
  const setDarkPalette = useCallback(
    (next: DarkPalette) => update({ darkPalette: next }),
    []
  );

  return { theme, setTheme, toggleTheme, darkPalette, setDarkPalette };
}
