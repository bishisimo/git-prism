import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./styles/tokens.css";
import "./styles/hljs-prism.css";

/** 屏蔽 webview 默认右键菜单；输入框与代码编辑器保留系统复制/粘贴菜单。 */
document.addEventListener("contextmenu", (e) => {
  const el = e.target;
  if (!(el instanceof Element)) {
    e.preventDefault();
    return;
  }
  if (
    el.closest(
      "input, textarea, [contenteditable='true'], .cm-editor, .n-input, .n-input-wrapper",
    )
  ) {
    return;
  }
  e.preventDefault();
});

const app = createApp(App);
app.use(createPinia());
app.mount("#app");
