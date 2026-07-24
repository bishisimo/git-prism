import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./styles/tokens.css";
import "./styles/hljs-prism.css";

/** 屏蔽 webview 默认右键菜单；业务菜单各自 preventDefault 后自绘。 */
document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

const app = createApp(App);
app.use(createPinia());
app.mount("#app");
