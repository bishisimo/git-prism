import { onBeforeUnmount, ref, type Ref } from "vue";

/** 水平拖拽调整宽度（px） */
export function useDragWidth(
  initial: number,
  opts: { min: number; max: number },
): {
  width: Ref<number>;
  onHandleDown: (e: MouseEvent) => void;
} {
  const width = ref(initial);
  let startX = 0;
  let startW = 0;

  const onMove = (e: MouseEvent) => {
    const next = startW + (e.clientX - startX);
    width.value = Math.min(opts.max, Math.max(opts.min, next));
  };

  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  const onHandleDown = (e: MouseEvent) => {
    e.preventDefault();
    startX = e.clientX;
    startW = width.value;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  onBeforeUnmount(onUp);

  return { width, onHandleDown };
}
