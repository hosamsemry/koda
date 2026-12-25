import { useCallback, useState, type PointerEvent as ReactPointerEvent } from "react";

interface ResizeHandleProps {
  orientation: "horizontal" | "vertical";
  onResize: (deltaPx: number) => void;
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

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      let lastPos = orientation === "vertical" ? event.clientX : event.clientY;
      setDragging(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = orientation === "vertical" ? "col-resize" : "row-resize";

      const handleMove = (moveEvent: PointerEvent) => {
        const currentPos = orientation === "vertical" ? moveEvent.clientX : moveEvent.clientY;
        const delta = currentPos - lastPos;
        if (delta !== 0) {
          lastPos = currentPos;
          onResize(delta);
        }
      };

      const handleUp = () => {
        setDragging(false);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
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
      className={`group relative z-10 flex shrink-0 items-center justify-center transition-colors ${
        isVertical
          ? "w-1.5 cursor-col-resize bg-slate-900 hover:bg-amber-500/30"
          : "h-1.5 cursor-row-resize bg-slate-900 hover:bg-amber-500/30"
      } ${dragging ? "bg-amber-500/50" : ""}`}
    >
      <div
        className={`rounded-full transition-colors ${
          isVertical ? "h-8 w-0.5" : "h-0.5 w-10"
        } ${dragging ? "bg-amber-400" : "bg-slate-700 group-hover:bg-amber-400"}`}
      />
    </div>
  );
}
