import { useRef, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import { Button, Tree, TreeItem, TreeItemContent } from "react-aria-components";
import { Plus, Waypoints } from "lucide-react";
import { showContextMenu } from "./context-menu";
import { isolateRenameInputKeyDown } from "./Library";
import LibrarySelection from "./LibrarySelection";
import RenameField from "./RenameField";
import type { MapSummary } from "./maps";
import { workspace } from "./window-workspace";

function report(operation: Promise<unknown>) {
  void operation.catch((error) => workspace.fail(error));
}

function MapRow({
  map,
  naming,
  onNavigate,
}: {
  map: MapSummary;
  naming: boolean;
  onNavigate?: () => void;
}) {
  const link = useRef<HTMLButtonElement>(null);
  const rename = () => workspace.update({ namingMap: { id: map.id, surface: "library" } });
  return (
    <>
      <span className="document-drag" aria-hidden="true">
        <span className="document-symbol">
          <Waypoints size={15} strokeWidth={1.5} />
        </span>
      </span>
      {naming ? (
        <RenameField
          label="Map name"
          title={map.title}
          onCommit={(title) => report(workspace.renameMap(map.id, title))}
          onDone={(restoreFocus) => {
            workspace.update({ namingMap: null });
            if (restoreFocus)
              requestAnimationFrame(() =>
                link.current?.closest<HTMLElement>('[role="row"]')?.focus(),
              );
          }}
        />
      ) : (
        <Button
          ref={link}
          className="document-link"
          aria-label={`Open map ${map.title}`}
          data-inknb-control={`library:map:${map.id}`}
          onDoubleClick={rename}
          onKeyDown={(event) => {
            if (event.key !== "F2") return;
            event.preventDefault();
            event.stopPropagation();
            rename();
          }}
          onPress={() => {
            report(workspace.openMap(map.id));
            onNavigate?.();
          }}
        >
          <span>
            <span className="document-label">{map.title}</span>
          </span>
        </Button>
      )}
    </>
  );
}

export default function LibraryMaps({ onNavigate }: { onNavigate?: () => void }) {
  const library = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const open = (identity: string | number) => {
    if (!library.maps.some((map) => map.id === identity)) return;
    report(workspace.openMap(String(identity)));
    onNavigate?.();
  };
  const contextMenu = (event: MouseEvent<HTMLElement>, map: MapSummary) => {
    if (event.currentTarget.querySelector("input")) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    report(
      showContextMenu({
        left: keyboard ? bounds.left : event.clientX,
        top: keyboard ? bounds.bottom : event.clientY,
        copy: false,
        actions: [
          { text: "Rename", action: () => workspace.update({ namingMap: { id: map.id, surface: "library" } }) },
          { text: "Duplicate", action: () => workspace.duplicateMap(map.id) },
          { text: "Move to Trash", action: () => workspace.deleteMap(map.id) },
        ],
      }),
    );
  };
  return (
    <section aria-label="Maps" className="library-maps">
      <div className="library-section-label">
        <span>Maps</span>
        <Button
          className="icon-button"
          aria-label="New map"
          data-inknb-control="map.new"
          onPress={() => {
            report(workspace.newMap());
            onNavigate?.();
          }}
        >
          <Plus size={13} />
        </Button>
      </div>
      {library.maps.length > 0 && (
        <div
          className="library-document-list"
          onKeyDownCapture={isolateRenameInputKeyDown}
        >
          <LibrarySelection />
          <Tree
            aria-label="Maps"
            className="library-items"
            selectionMode="single"
            selectionBehavior="replace"
            selectedKeys={library.activeMapId ? [library.activeMapId] : []}
            onAction={open}
            onSelectionChange={(keys) => {
              if (keys === "all") return;
              const identity = keys.values().next().value;
              if (identity !== undefined) open(identity);
            }}
          >
            {library.maps.map((map) => (
              <TreeItem
                key={map.id}
                id={map.id}
                textValue={map.title}
                className="library-row library-document library-map"
                onContextMenu={(event) => contextMenu(event, map)}
              >
                <TreeItemContent>
                  <MapRow
                    map={map}
                    naming={library.namingMap?.id === map.id && library.namingMap.surface === "library"}
                    onNavigate={onNavigate}
                  />
                </TreeItemContent>
              </TreeItem>
            ))}
          </Tree>
        </div>
      )}
    </section>
  );
}
