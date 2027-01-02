import { useEffect, useRef, useState } from "react";
import { Input, TextField } from "react-aria-components";
import { ArrowLeftRight, ArrowRight, Minus, Repeat2, Trash2 } from "lucide-react";
import IconButton from "./IconButton";
import type { MapArrow, MapConnection, MapOperation } from "./maps";

const arrows = [
  { value: "none", label: "Plain line", icon: Minus },
  { value: "forward", label: "One-way arrow", icon: ArrowRight },
  { value: "both", label: "Two-way arrow", icon: ArrowLeftRight },
] as const satisfies readonly { value: MapArrow; label: string; icon: typeof Minus }[];

export default function MapConnectionBar({
  connection,
  description,
  left,
  top,
  editing,
  onEdit,
  onDone,
}: {
  connection: MapConnection;
  description: string;
  left: number;
  top: number;
  editing: number;
  onEdit: (operations: MapOperation[]) => void;
  onDone: () => void;
}) {
  const [label, setLabel] = useState(connection.label);
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  useEffect(() => setLabel(connection.label), [connection.label]);
  useEffect(() => {
    if (!editing) return;
    input.current?.focus();
    input.current?.select();
  }, [editing]);
  const save = () => {
    const next = label.trim();
    if (next !== connection.label)
      onEdit([{ kind: "update-connection", connectionId: connection.id, label: next }]);
  };
  return (
    <div
      className="map-connection-bar"
      role="toolbar"
      aria-label={`Connection: ${description}`}
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <TextField
        className="map-connection-field"
        aria-label="Connection label"
        value={label}
        onChange={setLabel}
        maxLength={200}
      >
        <Input
          ref={input}
          placeholder="Label…"
          onBlur={() => {
            if (!cancelled.current) save();
            cancelled.current = false;
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            event.stopPropagation();
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            if (event.key === "Escape") {
              cancelled.current = true;
              setLabel(connection.label);
            }
            event.currentTarget.blur();
            onDone();
          }}
        />
      </TextField>
      <div role="group" aria-label="Arrow" className="map-connection-arrows">
        {arrows.map((option) => (
          <IconButton
            key={option.value}
            icon={option.icon}
            label={option.label}
            active={connection.arrow === option.value}
            onPress={() =>
              onEdit([
                { kind: "update-connection", connectionId: connection.id, arrow: option.value },
              ])
            }
          />
        ))}
      </div>
      <IconButton
        icon={Repeat2}
        label="Flip direction"
        disabled={connection.arrow !== "forward"}
        onPress={() =>
          onEdit([
            {
              kind: "update-connection",
              connectionId: connection.id,
              from: connection.to,
              to: connection.from,
            },
          ])
        }
      />
      <IconButton
        icon={Trash2}
        label="Remove connection"
        onPress={() => {
          cancelled.current = true;
          onEdit([{ kind: "remove-connection", connectionId: connection.id }]);
          onDone();
        }}
      />
    </div>
  );
}
