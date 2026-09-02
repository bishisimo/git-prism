import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./styles/tokens.css";
import "./styles/hljs-prism.css";
import { installEditableClipboard } from "./utils/editableClipboard";

installEditableClipboard();

const app = createApp(App);
app.use(createPinia());
app.mount("#app");
