import { useMessage, type MessageOptions } from "naive-ui";
import { useAppStore } from "../stores/app";
import { shortErrorLine } from "../utils/pushFailure";

export interface NotifyErrorOptions extends MessageOptions {
  title?: string;
  detail?: string;
  projectPath?: string;
  projectName?: string;
  /** 默认 true；仅极端兜底可关掉日志。 */
  log?: boolean;
}

const ERROR_TOAST: MessageOptions = { duration: 5000, closable: true };

/** 成功/警告/info 只 toast；error 默认同时写入会话错误日志。 */
export function useNotify() {
  const message = useMessage();
  const store = useAppStore();

  function error(content: unknown, options?: NotifyErrorOptions) {
    const {
      title,
      detail,
      projectPath,
      projectName,
      log = true,
      ...msgOpts
    } = options ?? {};
    const text = typeof content === "string" ? content : String(content);
    if (log) {
      store.recordOpError({
        title,
        message: shortErrorLine(text),
        detail: detail ?? text,
        projectPath,
        projectName,
      });
    }
    return message.error(text, { ...ERROR_TOAST, ...msgOpts });
  }

  return {
    success: message.success,
    warning: message.warning,
    info: message.info,
    loading: message.loading,
    error,
    destroyAll: message.destroyAll,
  };
}
