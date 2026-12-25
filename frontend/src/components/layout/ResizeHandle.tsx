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
      className={`group relative z-20 flex shrink-0 touch-none select-none items-center justify-center bg-transparent transition-colors ${
        isVertical
          ? "h-full w-1.5 cursor-col-resize hover:bg-emerald-500/15"
          : "h-1.5 w-full cursor-row-resize hover:bg-emerald-500/15"
      } ${dragging ? "bg-emerald-500/25" : ""}`}
    >
      <div
        className={`transition-colors ${
          isVertical ? "h-full w-px" : "h-px w-full"
        } ${dragging ? "bg-emerald-400" : "bg-slate-800 group-hover:bg-emerald-400"}`}
      />
      <div
        className={`pointer-events-none absolute rounded-full opacity-0 transition-opacity group-hover:opacity-100 ${
          isVertical ? "h-8 w-0.5" : "h-0.5 w-10"
        } ${dragging ? "bg-emerald-400 opacity-100" : "bg-emerald-400"}`}
      />
    </div>
  );
}
