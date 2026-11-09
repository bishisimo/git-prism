import type { GlobalThemeOverrides } from "naive-ui";
import type { AppearanceSettings } from "../types";
import { uiFontStack } from "./appearance";

const MONO = '"JetBrains Mono", ui-monospace, monospace';

type ThemeKind = "light" | "dark";

/** 与 tokens.css 同步的 IDE 色板（Naive 无法直接读 CSS 变量时的镜像）。 */
const PALETTE = {
  light: {
    text: "#20252B",
    text2: "#525C68",
    text3: "#77818C",
    border: "#D1D7DE",
    borderStrong: "#A9B2BD",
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
    text: "#E4E8ED",
    text2: "#A7B0BB",
    text3: "#7D8792",
    border: "#3A424C",
    borderStrong: "#59636F",
    hover: "#323941",
    body: "#1C2025",
    card: "#252A31",
    elevated: "#2B3139",
    muted: "#2D333B",
    input: "#171B20",
    primary: "#3FC18E",
    primaryHover: "#6BD7AA",
    primaryPressed: "#2FA878",
    success: "#5AAD6A",
    warning: "#E2A336",
    error: "#E05454",
    onPrimary: "#111419",
    focusRing: "0 0 0 2px rgba(63,193,142,.28)",
  },
} as const;

function buildOverrides(kind: ThemeKind, appearance: AppearanceSettings): GlobalThemeOverrides {
  const fontFamily = uiFontStack(appearance.uiFont);
  const fontSize = `${appearance.fontSize}px`;
  const p = PALETTE[kind];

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
      heightMedium: "28px",
      heightSmall: "26px",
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
  uiFont: "source-sans",
  fontSize: 13,
});
