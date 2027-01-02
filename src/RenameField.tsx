import { useRef, useState } from "react";
import { Input, TextField } from "react-aria-components";

export default function RenameField({
  label,
  title,
  onCommit,
  onDone,
}: {
  label: string;
  title: string;
  onCommit: (title: string) => void;
  onDone: (restoreFocus: boolean) => void;
}) {
  const [value, setValue] = useState(title);
  const cancelled = useRef(false);
  const keyboard = useRef(false);
  return (
    <TextField
      className="document-rename"
      aria-label={label}
      value={value}
      onChange={setValue}
    >
      <Input
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => {
          if (!cancelled.current && value.trim() && value.trim() !== title)
            onCommit(value);
          onDone(keyboard.current);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          cancelled.current = event.key === "Escape";
          keyboard.current = true;
          event.currentTarget.blur();
        }}
      />
    </TextField>
  );
}
