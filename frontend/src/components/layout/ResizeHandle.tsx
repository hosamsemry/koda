import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

interface ResizeHandleProps {
  orientation: "horizontal" | "vertical";
  onResize: (deltaPx: number, coords: { clientX: number; clientY: number }) => void;
  onReset?: () => void;
  ariaLabel: string;
}

/**
 * Draggable splitter handle.
 * - orientation="vertical" renders a vertical bar (drag left/right, col-resize)
 * - orientation="horizontal" renders a horizontal bar (drag up/down, row-resize)
 */
export function ResizeHandle({
  orientation,
  onResize,
  onReset,
  ariaLabel,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      cleanupRef.current?.();
      let lastPos = orientation === "vertical" ? event.clientX : event.clientY;
      setDragging(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = orientation === "vertical" ? "col-resize" : "row-resize";

      const handleMove = (moveEvent: PointerEvent) => {
        const currentPos = orientation === "vertical" ? moveEvent.clientX : moveEvent.clientY;
        const delta = currentPos - lastPos;
        lastPos = currentPos;
        onResize(delta, { clientX: moveEvent.clientX, clientY: moveEvent.clientY });
      };

      const teardown = () => {
        setDragging(false);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", teardown);
        window.removeEventListener("pointercancel", teardown);
        if (cleanupRef.current === teardown) {
          cleanupRef.current = null;
        }
      };

      cleanupRef.current = teardown;
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", teardown);
      window.addEventListener("pointercancel", teardown);
    },
    [orientation, onResize]
  );

  const isVertical = orientation === "vertical";

  return (
    <div
      role="separator"
      aria-orientation={isVertical ? "vertical" : "horizontal"}
      aria-label={ariaLabel}
      title="Drag to resize · Double-click to reset"
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      className={`group relative z-20 flex shrink-0 touch-none select-none items-center justify-center transition-colors ${
        isVertical
          ? "h-full w-2 cursor-col-resize border-x border-slate-800/80 bg-slate-900/90 hover:bg-amber-500/25"
          : "h-2 w-full cursor-row-resize border-y border-slate-800/80 bg-slate-900/90 hover:bg-amber-500/25"
      } ${dragging ? "bg-amber-500/40" : ""}`}
    >
      <div
        className={`rounded-full transition-colors ${
          isVertical ? "h-8 w-0.5" : "h-0.5 w-12"
        } ${dragging ? "bg-amber-400" : "bg-slate-600 group-hover:bg-amber-400"}`}
      />
    </div>
  );
}
