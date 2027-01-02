import { useRef } from "react";

export default function PanelResizer({
  label,
  className,
  minimum,
  maximum,
  value,
  active = true,
  agentControl,
  onChange,
}: {
  label: string;
  className: string;
  minimum: number;
  maximum: number;
  value: number;
  active?: boolean;
  agentControl?: string;
  onChange?: (width: number) => void;
}) {
  const drag = useRef<{ start: number; width: number } | null>(null);
  const change = (width: number) =>
    onChange?.(Math.min(maximum, Math.max(minimum, width)));
  const release = () => {
    drag.current = null;
  };
  return (
    <div
      className={className}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={Math.round(maximum)}
      aria-valuenow={Math.round(value)}
      tabIndex={active ? 0 : -1}
      data-inknb-control={agentControl}
      onPointerDown={(event) => {
        if (event.button !== 0 || !active) return;
        event.preventDefault();
        drag.current = { start: event.clientX, width: value };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current)
          change(drag.current.width + drag.current.start - event.clientX);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        change(
          event.key === "Home"
            ? minimum
            : event.key === "End"
              ? maximum
              : value + (event.key === "ArrowLeft" ? 24 : -24),
        );
      }}
    />
  );
}
