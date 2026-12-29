import { useState } from "react";

export interface HeartbeatItem {
  timestamp: string;
  status_code: number | null;
  response_time_ms: number;
  is_up: boolean;
  is_degraded: boolean;
  error_message?: string;
  sample_count?: number;
  failed_count?: number;
}

interface HeartbeatBarProps {
  items: HeartbeatItem[];
  slots?: number;
  heightClass?: string;
  showHoverReadout?: boolean;
}

export function HeartbeatBar({
  items,
  slots = 30,
  heightClass = "h-5",
  showHoverReadout = false,
}: HeartbeatBarProps) {
  const [hovered, setHovered] = useState<HeartbeatItem | null>(null);
  const visible = items.slice(-slots);
  const emptyCount = Math.max(0, slots - visible.length);

  return (
    <div>
      <div
        className={`flex items-stretch gap-0.5 ${heightClass}`}
        role="img"
        aria-label={`Heartbeat status across ${visible.length} recent checks`}
      >
        {Array.from({ length: emptyCount }).map((_, idx) => (
          <span
            key={`empty-${idx}`}
            className="flex-1 rounded-[2px] bg-slate-800/70"
            title="No check recorded"
          />
        ))}
        {visible.map((item, idx) => {
          const colorClass = !item.is_up
            ? "bg-rose-500 hover:bg-rose-400"
            : item.is_degraded
              ? "bg-amber-400 hover:bg-amber-300"
              : "bg-emerald-500 hover:bg-emerald-400";
          const stateLabel = !item.is_up ? "DOWN" : item.is_degraded ? "DEGRADED" : "UP";
          const tooltip = [
            `${stateLabel} · HTTP ${item.status_code ?? "ERR"} · ${item.response_time_ms} ms`,
            new Date(item.timestamp).toLocaleString(),
            item.sample_count && item.sample_count > 1
              ? `${item.sample_count} checks${item.failed_count ? ` (${item.failed_count} failed)` : ""}`
              : null,
            item.error_message || null,
          ]
            .filter(Boolean)
            .join("\n");
          return (
            <span
              key={`${item.timestamp}-${idx}`}
              title={tooltip}
              onMouseEnter={() => showHoverReadout && setHovered(item)}
              onMouseLeave={() => showHoverReadout && setHovered(null)}
              className={`flex-1 rounded-[2px] transition-opacity ${colorClass}`}
            />
          );
        })}
      </div>

      {showHoverReadout && (
        <div className="mt-1.5 flex min-h-4 items-center justify-between font-mono text-[10px] text-slate-500">
          {hovered ? (
            <span className="truncate text-slate-300">
              <span
                className={
                  !hovered.is_up
                    ? "font-bold text-rose-300"
                    : hovered.is_degraded
                      ? "font-bold text-amber-300"
                      : "font-bold text-emerald-300"
                }
              >
                {!hovered.is_up ? "DOWN" : hovered.is_degraded ? "DEGRADED" : "UP"}
              </span>{" "}
              · HTTP {hovered.status_code ?? "ERR"} · {hovered.response_time_ms} ms ·{" "}
              {new Date(hovered.timestamp).toLocaleString()}
              {hovered.error_message ? ` · ${hovered.error_message}` : ""}
            </span>
          ) : (
            <>
              <span>
                {visible.length > 0 ? new Date(visible[0].timestamp).toLocaleString() : "No history"}
              </span>
              <span>
                {visible.length > 0
                  ? new Date(visible[visible.length - 1].timestamp).toLocaleString()
                  : ""}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
