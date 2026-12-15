import { createApp, nextTick } from "vue";
import { createPinia } from "pinia";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App.vue";
import "./styles/tokens.css";
import "./styles/hljs-prism.css";
import { installEditableClipboard } from "./utils/editableClipboard";
import { appliedAppearance, applyAppearance, readCachedAppearance } from "./theme/appearance";

installEditableClipboard();

// 设置文件异步加载前，先按上次的外观（或默认外观）绘制首帧。
applyAppearance(readCachedAppearance() ?? appliedAppearance.value);

const app = createApp(App);
app.use(createPinia());
app.mount("#app");

// 主窗口以隐藏状态创建（tauri.conf.json），首帧渲染完成后再显示，避免白屏。
// 隐藏窗口里 requestAnimationFrame 可能被节流，这里用 setTimeout 等待布局完成。
if (isTauri()) {
  void nextTick(() => {
    setTimeout(() => {
      const win = getCurrentWindow();
      const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-window").trim();
      void win
        .setBackgroundColor(bg || "#101215")
        .catch(() => {})
        .finally(() => win.show().catch(() => {}));
    }, 0);
  });
}
