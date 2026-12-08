<script setup lang="ts">
import { useProjectStatusWatch } from "./composables/useProjectStatusWatch";
import { computed, onMounted } from "vue";
import {
  NConfigProvider,
  NDialogProvider,
  NMessageProvider,
  darkTheme,
  zhCN,
  dateZhCN,
} from "naive-ui";
import { buildPrismThemeOverrides } from "./theme/naive";
import { appliedAppearance, isDarkTheme } from "./theme/appearance";
import { useAppStore } from "./stores/app";
import AppShell from "./components/shell/AppShell.vue";
import SettingsPage from "./components/shell/SettingsPage.vue";

const store = useAppStore();
useProjectStatusWatch();

const naiveTheme = computed(() => (isDarkTheme.value ? darkTheme : null));
const themeOverrides = computed(() =>
  buildPrismThemeOverrides(isDarkTheme.value ? "dark" : "light", appliedAppearance.value),
);

onMounted(() => {
  void store.bootstrap();
});
</script>

<template>
  <NConfigProvider
    :theme="naiveTheme"
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
  >
    <NMessageProvider>
      <NDialogProvider>
        <div class="app-root">
          <SettingsPage v-if="store.showSettings" />
          <AppShell v-else />
        </div>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>

<style>
/* Naive 包裹层也要吃满视口，否则全屏时主区高度断在内容高度 */
html,
body,
#app {
  height: 100%;
}

#app > .n-config-provider,
.n-config-provider {
  height: 100%;
}

.n-config-provider > .n-dialog-provider,
.n-message-provider,
.n-dialog-provider {
  height: 100%;
  display: block;
}
</style>

<style scoped>
.app-root {
  height: 100%;
  width: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
</style>
