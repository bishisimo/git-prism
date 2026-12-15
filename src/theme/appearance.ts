import { computed, ref } from "vue";
import type { AppearanceSettings, ThemePreference, UiFontPreference, UiFontSize } from "../types";

export type ResolvedTheme = "light" | "dark";

const FONT_STACKS: Record<UiFontPreference, string> = {
  "source-sans": '"Source Sans 3", "Segoe UI", sans-serif',
  "jetbrains-mono": '"JetBrains Mono", ui-monospace, monospace',
  system: 'system-ui, "Segoe UI", sans-serif',
};

const ALLOWED_SIZES = new Set<number>([12, 13, 14, 15, 16]);

/** 当前已解析并应用到 DOM 的主题（含 system → light/dark）。 */
export const resolvedTheme = ref<ResolvedTheme>("dark");

/** 当前已应用的外观偏好（供 Naive overrides 等消费）。 */
export const appliedAppearance = ref<AppearanceSettings>({
  theme: "dark",
  colorScheme: "sky",
  uiFont: "source-sans",
  fontSize: 13,
});

export const isDarkTheme = computed(() => resolvedTheme.value === "dark");

let mediaQuery: MediaQueryList | null = null;
let mediaHandler: ((e: MediaQueryListEvent) => void) | null = null;

function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** 将偏好解析为实际 light/dark。 */
export function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === "system") return systemPrefersDark() ? "dark" : "light";
  return pref;
}

export function uiFontStack(uiFont: UiFontPreference): string {
  return FONT_STACKS[uiFont] ?? FONT_STACKS["source-sans"];
}

function normalizeFontSize(size: number | string): UiFontSize {
  const n = typeof size === "string" ? Number(size) : size;
  if (ALLOWED_SIZES.has(n)) return n as UiFontSize;
  return 13;
}

function detachSystemListener() {
  if (mediaQuery && mediaHandler) {
    mediaQuery.removeEventListener("change", mediaHandler);
  }
  mediaQuery = null;
  mediaHandler = null;
}

function attachSystemListener(appearance: AppearanceSettings) {
  detachSystemListener();
  if (appearance.theme !== "system" || typeof window === "undefined" || !window.matchMedia) {
    return;
  }
  mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaHandler = () => {
    applyAppearance(appearance);
  };
  mediaQuery.addEventListener("change", mediaHandler);
}

/**
 * 将外观偏好写到 documentElement（data-theme、字体、字号），
 * 并在 theme=system 时监听系统配色变化。
 */
export function applyAppearance(appearance: AppearanceSettings) {
  const next: AppearanceSettings = {
    theme: appearance.theme,
    colorScheme: appearance.colorScheme ?? "sky",
    uiFont: appearance.uiFont,
    fontSize: normalizeFontSize(appearance.fontSize as number | string),
  };
  const theme = resolveTheme(next.theme);
  resolvedTheme.value = theme;
  appliedAppearance.value = next;

  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.colorScheme = next.colorScheme;
  root.style.setProperty("--sans", uiFontStack(next.uiFont));
  root.style.setProperty("--app-font-size", `${next.fontSize}px`);

  attachSystemListener(next);
  writeCachedAppearance(next);
}

/**
 * 外观偏好的本地缓存：设置文件需异步读取，启动时先用缓存同步应用，
 * 避免首帧按默认主题绘制后再切换造成闪烁。index.html 的内联脚本读取同一个 key。
 */
export const APPEARANCE_CACHE_KEY = "git-prism:appearance";

function writeCachedAppearance(appearance: AppearanceSettings) {
  try {
    localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(appearance));
  } catch {
    // 存储不可用时只是失去启动加速，不影响功能
  }
}

export function readCachedAppearance(): AppearanceSettings | null {
  try {
    const raw = localStorage.getItem(APPEARANCE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
    if (!parsed || typeof parsed !== "object" || !parsed.theme) return null;
    return { ...appliedAppearance.value, ...parsed } as AppearanceSettings;
  } catch {
    return null;
  }
}
