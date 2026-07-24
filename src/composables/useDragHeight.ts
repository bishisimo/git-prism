import { onBeforeUnmount, ref, type Ref } from "vue";

/** 垂直拖拽调整高度（px）；向上拖增大高度。 */
export function useDragHeight(
  initial: number,
  opts: { min: number; max: number },
): {
  height: Ref<number>;
  onHandleDown: (e: MouseEvent) => void;
} {
  const height = ref(initial);
  let startY = 0;
  let startH = 0;

  const onMove = (e: MouseEvent) => {
    const next = startH - (e.clientY - startY);
    height.value = Math.min(opts.max, Math.max(opts.min, next));
  };

  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  const onHandleDown = (e: MouseEvent) => {
    e.preventDefault();
    startY = e.clientY;
    startH = height.value;
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  onBeforeUnmount(onUp);

  return { height, onHandleDown };
}
