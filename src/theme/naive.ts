import type { GlobalThemeOverrides } from "naive-ui";
import type { AppearanceSettings } from "../types";
import { uiFontStack } from "./appearance";

const MONO = '"JetBrains Mono", ui-monospace, monospace';

type ThemeKind = "light" | "dark";

const ACCENTS = {
  sky: {
    light: { primary: "#356b78", primaryHover: "#285865", primaryPressed: "#204954", focusRing: "0 0 0 2px rgba(53,107,120,.24)" },
    dark: { primary: "#83c0cc", primaryHover: "#a6d5dd", primaryPressed: "#6baab8", focusRing: "0 0 0 2px rgba(131,192,204,.3)" },
  },
  vermilion: {
    light: { primary: "#a34739", primaryHover: "#87392e", primaryPressed: "#6f3028", focusRing: "0 0 0 2px rgba(163,71,57,.24)" },
    dark: { primary: "#e49a89", primaryHover: "#efb4a7", primaryPressed: "#ce8271", focusRing: "0 0 0 2px rgba(228,154,137,.3)" },
  },
  bamboo: {
    light: { primary: "#486c4e", primaryHover: "#395a40", primaryPressed: "#2d4934", focusRing: "0 0 0 2px rgba(72,108,78,.24)" },
    dark: { primary: "#a5c58d", primaryHover: "#bed8a9", primaryPressed: "#8eaf78", focusRing: "0 0 0 2px rgba(165,197,141,.3)" },
  },
} as const;

/** 与 tokens.css 同步的 IDE 色板（Naive 无法直接读 CSS 变量时的镜像）。 */
const PALETTE = {
  light: {
    text: "#20252B",
    text2: "#525C68",
    text3: "#626E7B",
    border: "#D1D7DE",
    borderStrong: "#8492A3",
    hover: "#E1E6EB",
    body: "#F3F5F7",
    card: "#FFFFFF",
    elevated: "#FFFFFF",
    muted: "#EDF0F3",
    input: "#FFFFFF",
    primary: "#087F5B",
    primaryHover: "#056448",
    primaryPressed: "#034E38",
    success: "#1A7F37",
    warning: "#9A6700",
    error: "#CF222E",
    onPrimary: "#FFFFFF",
    focusRing: "0 0 0 2px rgba(8,127,91,.24)",
  },
  dark: {
    text: "#eceef2",
    text2: "#a4adbb",
    text3: "#8993a3",
    border: "#292d33",
    borderStrong: "#738096",
    hover: "#252a32",
    body: "#101215",
    card: "#16181c",
    elevated: "#1b2028",
    muted: "#24282e",
    input: "#101317",
    primary: "#8cb4ff",
    primaryHover: "#b2cdff",
    primaryPressed: "#8cb4ff",
    success: "#8ad0aa",
    warning: "#e5bd78",
    error: "#ee969e",
    onPrimary: "#111419",
    focusRing: "0 0 0 2px rgba(140,180,255,.3)",
  },
} as const;

function buildOverrides(kind: ThemeKind, appearance: AppearanceSettings): GlobalThemeOverrides {
  const fontFamily = uiFontStack(appearance.uiFont);
  const fontSize = `${appearance.fontSize}px`;
  const p = { ...PALETTE[kind], ...ACCENTS[appearance.colorScheme ?? "sky"][kind] };

  return {
    common: {
      primaryColor: p.primary,
      primaryColorHover: p.primaryHover,
      primaryColorPressed: p.primaryPressed,
      primaryColorSuppl: p.primary,
      successColor: p.success,
      warningColor: p.warning,
      errorColor: p.error,
      fontFamily,
      fontFamilyMono: MONO,
      fontSize,
      borderRadius: "5px",
      textColorBase: p.text,
      textColor1: p.text,
      textColor2: p.text2,
      textColor3: p.text3,
      borderColor: p.border,
      dividerColor: p.border,
      hoverColor: p.hover,
      bodyColor: p.body,
      cardColor: p.card,
      modalColor: p.elevated,
      popoverColor: p.elevated,
      inputColor: p.input,
      actionColor: p.muted,
    },
    Button: {
      heightMedium: "32px",
      heightSmall: "28px",
      fontSizeMedium: fontSize,
      fontSizeSmall: `${Math.max(11, appearance.fontSize - 1)}px`,
      paddingMedium: "0 11px",
      paddingSmall: "0 10px",
      border: `1px solid ${p.border}`,
      borderHover: `1px solid ${p.borderStrong}`,
      borderPressed: `1px solid ${p.borderStrong}`,
      color: p.card,
      colorHover: p.hover,
      colorPressed: p.muted,
      textColor: p.text,
      textColorHover: p.text,
      textColorPressed: p.text,
      borderPrimary: `1px solid ${p.primary}`,
      borderHoverPrimary: `1px solid ${p.primaryHover}`,
      borderPressedPrimary: `1px solid ${p.primaryPressed}`,
      colorPrimary: p.primary,
      colorHoverPrimary: p.primaryHover,
      colorPressedPrimary: p.primaryPressed,
      textColorPrimary: p.onPrimary,
      textColorHoverPrimary: p.onPrimary,
      textColorPressedPrimary: p.onPrimary,
      textColorFocusPrimary: p.onPrimary,
      colorFocusPrimary: p.primary,
      colorDisabled: p.muted,
      textColorDisabled: p.text3,
      colorDisabledPrimary: p.muted,
      textColorDisabledPrimary: p.text3,
      borderDisabledPrimary: `1px solid ${p.border}`,
      opacityDisabled: "1",
      borderRadiusMedium: "5px",
      borderRadiusSmall: "4px",
      borderRadiusTiny: "3px",
    },
    Input: {
      heightMedium: "32px",
      heightSmall: "28px",
      border: `1px solid ${p.border}`,
      borderHover: `1px solid ${p.borderStrong}`,
      borderFocus: `1px solid ${p.primary}`,
      boxShadowFocus: p.focusRing,
      color: p.input,
      colorFocus: p.input,
      textColor: p.text,
      placeholderColor: p.text3,
      caretColor: p.primary,
      borderRadius: "5px",
    },
    Checkbox: {
      colorChecked: p.primary,
      checkMarkColor: p.onPrimary,
      border: `1px solid ${p.borderStrong}`,
      borderChecked: `1px solid ${p.primary}`,
      borderFocus: `1px solid ${p.primary}`,
      boxShadowFocus: p.focusRing,
    },
    Switch: {
      railColor: p.borderStrong,
      railColorActive: p.primary,
      boxShadowFocus: p.focusRing,
    },
    Tabs: {
      tabFontSizeMedium: fontSize,
      tabFontSizeSmall: `${Math.max(11, appearance.fontSize - 0.5)}px`,
      tabTextColorLine: p.text2,
      tabTextColorActiveLine: p.primaryHover,
      tabTextColorHoverLine: p.text,
      barColor: p.primary,
      tabGapMediumLine: "20px",
      tabGapSmallLine: "16px",
      tabPaddingMediumLine: "10px 0",
      tabPaddingSmallLine: "8px 0",
    },
    Select: {
      peers: {
        InternalSelection: {
          border: `1px solid ${p.border}`,
          borderHover: `1px solid ${p.borderStrong}`,
          borderActive: `1px solid ${p.primary}`,
          borderFocus: `1px solid ${p.primary}`,
          boxShadowActive: p.focusRing,
          boxShadowFocus: p.focusRing,
          color: p.input,
          textColor: p.text,
          placeholderColor: p.text3,
          arrowColor: p.text2,
          heightSmall: "28px",
          heightMedium: "32px",
        },
      },
    },
    Dropdown: {
      color: p.elevated,
      optionColorHover: p.hover,
      optionTextColor: p.text,
      optionTextColorHover: p.text,
      borderColor: p.border,
      boxShadow: kind === "dark"
        ? "0 4px 16px rgba(0,0,0,0.45)"
        : "0 2px 8px rgba(30,31,34,0.1)",
    },
    Dialog: {
      color: p.elevated,
      titleTextColor: p.text,
      textColor: p.text2,
      border: `1px solid ${p.border}`,
      borderRadius: "7px",
    },
    Modal: {
      borderRadius: "7px",
    },
    Tooltip: {
      color: kind === "dark" ? "#393B40" : "#1E1F22",
      textColor: kind === "dark" ? "#DFE1E5" : "#FFFFFF",
    },
  };
}

/** 按解析后的主题与外观偏好生成 Naive overrides。 */
export function buildPrismThemeOverrides(
  kind: ThemeKind,
  appearance: AppearanceSettings,
): GlobalThemeOverrides {
  return buildOverrides(kind, appearance);
}

/** 默认浅色 overrides（启动前占位）。 */
export const prismThemeOverrides = buildOverrides("light", {
  theme: "system",
  colorScheme: "sky",
  uiFont: "source-sans",
  fontSize: 13,
});
