import { useEffect, useMemo, useState } from "react";
import { Button, Input, TextField } from "react-aria-components";
import { Check, Search } from "lucide-react";
import { headingKey, nodeTitle } from "./maps";
import type { MapDocumentHeadings, MapSnapshot } from "./maps";
import { PanelBody, PanelEmpty, PanelModal } from "./PanelPopover";
import { workspace } from "./window-workspace";

export interface PickedHeading {
  documentId: string;
  headingId: string;
  title: string;
  level: number;
  documentTitle: string;
}

const levels = [
  { label: "All", maximum: 6 },
  { label: "H1–H2", maximum: 2 },
  { label: "H1–H3", maximum: 3 },
];

export default function MapHeadingPicker({
  open,
  map,
  documentId,
  onAdd,
  onLocate,
  onClose,
}: {
  open: boolean;
  map: MapSnapshot;
  documentId?: string;
  onAdd: (headings: PickedHeading[]) => void;
  onLocate: (nodeId: string) => void;
  onClose: () => void;
}) {
  const [documents, setDocuments] = useState<MapDocumentHeadings[] | null>(null);
  const [query, setQuery] = useState("");
  const [maximum, setMaximum] = useState(6);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!open) return;
    let current = true;
    setQuery("");
    setPicked(new Set());
    setDocuments(null);
    workspace
      .request({ kind: "map-headings" })
      .then((result) => {
        if (current) setDocuments(result as MapDocumentHeadings[]);
      })
      .catch((error) => workspace.fail(error));
    return () => {
      current = false;
    };
  }, [open, documentId]);
  const nodes = useMemo(
    () => new Map(map.nodes.map((node) => [headingKey(node), node.id])),
    [map.nodes],
  );
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const groups = (documents ?? [])
    .filter((document) => !documentId || document.documentId === documentId)
    .map((document) => ({
      ...document,
      headings: document.headings
        .filter(
          (heading) =>
            heading.level <= maximum &&
            terms.every((term) =>
              `${heading.title} ${document.title}`.toLocaleLowerCase().includes(term),
            ),
        )
        .map((heading) => ({
          ...heading,
          key: headingKey({ documentId: document.documentId, headingId: heading.identity }),
        })),
    }))
    .filter((document) => document.headings.length);
  const toggle = (keys: string[], selected: boolean) => {
    const next = new Set(picked);
    for (const key of keys)
      if (selected) next.add(key);
      else next.delete(key);
    setPicked(next);
  };
  const add = () => {
    const headings = (documents ?? []).flatMap((document) =>
      document.headings.flatMap((heading): PickedHeading[] => {
        const key = headingKey({ documentId: document.documentId, headingId: heading.identity });
        return picked.has(key) && !nodes.has(key)
          ? [
              {
                documentId: document.documentId,
                headingId: heading.identity,
                title: heading.title,
                level: heading.level,
                documentTitle: document.title,
              },
            ]
          : [];
      }),
    );
    onClose();
    if (headings.length) onAdd(headings);
  };
  return (
    <PanelModal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      className="map-heading-picker"
      title="Add headings"
      size="wide"
      placement="top"
    >
      <PanelBody className="command-search-body">
        <TextField
          className="command-search"
          aria-label="Search headings"
          value={query}
          onChange={setQuery}
        >
          <Search size={17} aria-hidden="true" />
          <Input
            autoFocus
            placeholder="Search headings…"
            onKeyDown={(event) => {
              if (event.key === "Enter" && picked.size && !event.nativeEvent.isComposing) {
                event.preventDefault();
                add();
              }
            }}
          />
        </TextField>
        <div className="map-picker-levels" role="group" aria-label="Heading levels">
          {levels.map((level) => (
            <Button
              key={level.label}
              className="text-button"
              aria-pressed={maximum === level.maximum}
              onPress={() => setMaximum(level.maximum)}
            >
              {level.label}
            </Button>
          ))}
        </div>
      </PanelBody>
      <PanelBody className="command-results" layout="list">
        {groups.map((document) => {
          const available = document.headings.filter((heading) => !nodes.has(heading.key));
          const all =
            available.length > 0 && available.every((heading) => picked.has(heading.key));
          const top = Math.min(...document.headings.map((heading) => heading.level));
          return (
            <section key={document.documentId} className="map-picker-document" aria-label={document.title}>
              <header>
                <h3>{document.title}</h3>
                {available.length > 0 && (
                  <Button
                    className="text-button"
                    aria-label={`${all ? "Clear" : "Select all in"} ${document.title}`}
                    onPress={() => toggle(available.map((heading) => heading.key), !all)}
                  >
                    {all ? "Clear" : "Select all"}
                  </Button>
                )}
              </header>
              {document.headings.map((heading) => {
                const nodeId = nodes.get(heading.key);
                const selected = picked.has(heading.key);
                return (
                  <button
                    key={heading.identity}
                    type="button"
                    className="command-option map-picker-heading"
                    role={nodeId ? undefined : "checkbox"}
                    aria-checked={nodeId ? undefined : selected}
                    aria-label={nodeId ? `Show ${nodeTitle(heading)} on map` : nodeTitle(heading)}
                    style={{ "--map-heading-depth": heading.level - top } as React.CSSProperties}
                    onClick={() => {
                      if (nodeId) {
                        onClose();
                        onLocate(nodeId);
                      } else toggle([heading.key], !selected);
                    }}
                  >
                    <span className="command-option-label">{nodeTitle(heading)}</span>
                    {nodeId ? (
                      <small>On map</small>
                    ) : (
                      <span className="map-picker-check" data-checked={selected || undefined}>
                        {selected && <Check size={12} strokeWidth={2} aria-hidden="true" />}
                      </span>
                    )}
                  </button>
                );
              })}
            </section>
          );
        })}
        {!documents && <PanelEmpty>Loading headings…</PanelEmpty>}
        {documents && !groups.length && (
          <PanelEmpty>
            {query ? "No matching headings." : "There are no headings here yet."}
          </PanelEmpty>
        )}
      </PanelBody>
      <PanelBody className="map-picker-footer">
        <Button className="text-button map-primary" isDisabled={!picked.size} onPress={add}>
          {picked.size
            ? `Add ${picked.size} heading${picked.size === 1 ? "" : "s"}`
            : "Add headings"}
        </Button>
      </PanelBody>
    </PanelModal>
  );
}
