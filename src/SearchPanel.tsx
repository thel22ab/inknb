import { useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import { Input, TextField } from "react-aria-components";
import { Search } from "lucide-react";
import { PanelBody, PanelEmpty, PanelModal } from "./PanelPopover";
import { workspace } from "./window-workspace";
import "./command-palette.css";

export interface SearchOption {
  id: string;
  label: string;
  detail?: string;
  select: () => void | Promise<void>;
}

export default function SearchPanel({
  open,
  title,
  placeholder,
  empty,
  options,
  onClose,
}: {
  open: boolean;
  title: string;
  placeholder: string;
  empty: string;
  options: SearchOption[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
  }, [open, title]);
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const matches = options.filter((option) =>
    terms.every((term) =>
      `${option.label} ${option.detail ?? ""}`.toLocaleLowerCase().includes(term),
    ),
  );
  const selected = matches[Math.min(index, matches.length - 1)];
  const run = (option: SearchOption) => {
    flushSync(onClose);
    void Promise.resolve()
      .then(option.select)
      .catch((error) => workspace.fail(error));
  };
  return (
    <PanelModal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      className="search-panel"
      title={title}
      size="wide"
      placement="top"
    >
      <PanelBody className="command-search-body">
        <TextField
          className="command-search"
          aria-label={title}
          value={query}
          onChange={(value) => {
            setQuery(value);
            setIndex(0);
          }}
        >
          <Search size={17} aria-hidden="true" />
          <Input
            autoFocus
            placeholder={placeholder}
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={selected ? `${listId}-${selected.id}` : undefined}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (!matches.length) return;
                const current = Math.min(index, matches.length - 1);
                const next =
                  (current + (event.key === "ArrowDown" ? 1 : -1) + matches.length) %
                  matches.length;
                setIndex(next);
                document
                  .getElementById(`${listId}-${matches[next].id}`)
                  ?.scrollIntoView({ block: "nearest" });
              }
              if (event.key === "Enter") {
                event.preventDefault();
                if (selected && !event.repeat) run(selected);
              }
            }}
          />
        </TextField>
      </PanelBody>
      <PanelBody className="command-results" layout="list">
        <div id={listId} role="listbox" aria-label={title}>
          {matches.map((option, position) => (
            <button
              type="button"
              key={option.id}
              id={`${listId}-${option.id}`}
              role="option"
              aria-selected={option === selected}
              className="command-option"
              tabIndex={-1}
              onMouseEnter={() => setIndex(position)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(option)}
            >
              <span>
                <span className="command-option-label">{option.label}</span>
                {option.detail && <small>{option.detail}</small>}
              </span>
            </button>
          ))}
        </div>
        {!matches.length && <PanelEmpty>{options.length ? "No matches." : empty}</PanelEmpty>}
      </PanelBody>
    </PanelModal>
  );
}
