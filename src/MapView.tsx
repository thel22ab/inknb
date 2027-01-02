import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover, Separator } from "react-aria-components";
import { Check, Ellipsis, ListPlus, Maximize, Minus, Plus, Redo2, Undo2, Workflow } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import IconButton from "./IconButton";
import MapCanvas, { topMostNodes } from "./MapCanvas";
import type { MapSelection } from "./MapCanvas";
import MapHeadingPicker from "./MapHeadingPicker";
import type { PickedHeading } from "./MapHeadingPicker";
import MapReader, { openNodeDocument } from "./MapReader";
import { PanelBody, PanelModal } from "./PanelPopover";
import PanelResizer from "./PanelResizer";
import RenameField from "./RenameField";
import SearchPanel from "./SearchPanel";
import { arrangeMap } from "./map-arrange";
import { gridPlacement, makeRoom, mapFrames, nearbyPlacement, placeInside } from "./map-layout";
import type { MapPoint } from "./map-layout";
import { connectionSentence, headingKey, nodeTitle, withContents } from "./maps";
import type { MapCamera, MapDocumentHeadings, MapOperation, MapSnapshot, ResolvedMapNode } from "./maps";
import { shortcutTooltip } from "./shortcuts";
import { useMapCamera } from "./use-map-camera";
import { workspace } from "./window-workspace";
import "./maps.css";

const narrowWidth = 760;
const minimumReader = 320;
const maximumReader = 560;
const emptyNodes: ReadonlySet<string> = new Set();

type MapPanel =
  | { kind: "headings"; point: MapPoint | null; documentId?: string }
  | { kind: "connect"; nodeId: string }
  | { kind: "connections"; nodeId: string }
  | { kind: "put-inside"; nodeId: string }
  | { kind: "attach"; nodeId: string; documents: MapDocumentHeadings[] }
  | { kind: "confirm-restore"; pointId: string };

function changeOperations(
  before: readonly ResolvedMapNode[],
  after: readonly ResolvedMapNode[],
): MapOperation[] {
  const previous = new Map(before.map((node) => [node.id, node]));
  const operations: MapOperation[] = [];
  for (const node of after) {
    const old = previous.get(node.id);
    if (!old) continue;
    if (node.parentId !== old.parentId)
      operations.push({ kind: "set-parent", nodeId: node.id, parentId: node.parentId });
    if (node.x !== old.x || node.y !== old.y)
      operations.push({ kind: "move-node", nodeId: node.id, x: node.x, y: node.y });
  }
  return operations;
}

function report(operation: Promise<unknown>) {
  void operation.catch((error) => workspace.fail(error));
}

function MapWorkspace({ map }: { map: MapSnapshot }) {
  const library = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const initial = useRef(workspace.mapView(map.id)).current;
  const nodes = useMemo(() => new Map(map.nodes.map((node) => [node.id, node])), [map.nodes]);
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const revision = useRef(map.revision);
  revision.current = map.revision;
  const tidyingRef = useRef(false);
  const restored = initial.selectedNodeId && nodes.has(initial.selectedNodeId) ? initial.selectedNodeId : null;
  const [selection, setSelection] = useState<MapSelection>({
    nodeIds: restored ? new Set([restored]) : emptyNodes,
    connectionId: null,
  });
  const [focusedId, setFocusedId] = useState(restored);
  const [readerId, setReaderId] = useState(initial.readerOpen ? restored : null);
  const [panel, setPanel] = useState<MapPanel | null>(null);
  const [width, setWidth] = useState(window.innerWidth);
  const [announcement, setAnnouncement] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [tidying, setTidying] = useState(false);
  const remember = useCallback(
    (camera: MapCamera) => workspace.rememberMapView(map.id, { camera }),
    [map.id],
  );
  const control = useMapCamera(viewport, initial.camera, map.nodes, map.connections, remember);
  const readerNode = readerId ? nodes.get(readerId) : undefined;
  const narrow = width <= narrowWidth;
  const maximum = Math.max(minimumReader, Math.min(maximumReader, width - 360));
  const readerWidth = Math.min(maximum, library.mapReaderWidth);
  const naming = library.namingMap?.id === map.id && library.namingMap.surface === "map";
  const point = [...map.points].reverse().find((candidate) => candidate.status === "open");
  const highlighted = useMemo(
    () => ({
      nodeIds: new Set(point?.nodeIds),
      connectionIds: new Set(point?.connectionIds),
    }),
    [point?.id],
  );
  const edit = useCallback((operations: MapOperation[]) => report(workspace.editMap(operations)), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    workspace.rememberMapView(map.id, {
      selectedNodeId: readerId ?? (selection.nodeIds.size === 1 ? [...selection.nodeIds][0] : null),
      readerOpen: Boolean(readerId),
    });
  }, [map.id, readerId, selection]);
  useEffect(() => {
    const nodeIds = new Set([...selection.nodeIds].filter((identity) => nodes.has(identity)));
    const connectionId = map.connections.some(
      (connection) => connection.id === selection.connectionId,
    )
      ? selection.connectionId
      : null;
    if (nodeIds.size !== selection.nodeIds.size || connectionId !== selection.connectionId)
      setSelection({ nodeIds, connectionId });
    if (readerId && !nodes.has(readerId)) setReaderId(null);
  }, [nodes, map.connections, selection, readerId]);
  useEffect(() => {
    void getCurrentWindow().setTitle(
      `${library.spaceTitle} · ${map.title} · ink and butter${library.profile ? ` · ${library.profile}` : ""}`,
    );
  }, [library.spaceTitle, map.title, library.profile]);
  useEffect(() => {
    if (!naming) viewport.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, [naming]);

  const focusElement = (nodeId: string) =>
    requestAnimationFrame(() =>
      viewport.current
        ?.querySelector<HTMLElement>(`[data-map-node="${nodeId}"]`)
        ?.focus({ preventScroll: true }),
    );
  const focusNode = (nodeId: string, options?: { read?: boolean }) => {
    setFocusedId(nodeId);
    focusElement(nodeId);
    if (!options?.read) return;
    setSelection({ nodeIds: new Set([nodeId]), connectionId: null });
    if (readerId) setReaderId(nodeId);
    control.reveal(nodes.get(nodeId)!);
  };
  const read = (nodeId: string) => {
    setSelection({ nodeIds: new Set([nodeId]), connectionId: null });
    setReaderId(nodeId);
  };
  const locate = (nodeId: string) => {
    const node = nodes.get(nodeId);
    if (!node) return;
    setSelection({ nodeIds: new Set([nodeId]), connectionId: null });
    setFocusedId(nodeId);
    control.center(node);
  };
  useEffect(() => {
    if (!readerNode || narrow) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => control.reveal(readerNode));
    });
    return () => cancelAnimationFrame(frame);
  }, [readerId, narrow]);
  const closeReader = () => {
    if (!readerId) return false;
    const identity = readerId;
    setReaderId(null);
    setFocusedId(identity);
    focusElement(identity);
    return true;
  };
  const connect = (from: string, to: string) => {
    const existing = map.connections.find(
      (connection) =>
        !connection.label &&
        connection.arrow === "none" &&
        ((connection.from === from && connection.to === to) ||
          (connection.from === to && connection.to === from)),
    );
    const id = existing?.id ?? crypto.randomUUID();
    if (!existing)
      edit([
        {
          kind: "add-connection",
          connection: { id, from, to, label: "", arrow: "none", route: null },
        },
      ]);
    setSelection({ nodeIds: emptyNodes, connectionId: id });
    setAnnouncement(
      `${nodeTitle(nodes.get(from)!)} ${existing ? "is already connected" : "connected"} to ${nodeTitle(nodes.get(to)!)}`,
    );
  };
  const addHeadings = (headings: PickedHeading[], at: MapPoint | null) => {
    const points = gridPlacement(
      map.nodes,
      headings.length,
      at ?? { x: control.camera.x, y: control.camera.y },
    );
    const identities = headings.map(() => crypto.randomUUID());
    edit(
      headings.map((heading, index) => ({
        kind: "add-node",
        node: { id: identities[index], ...heading, parentId: null, ...points[index] },
      })),
    );
    setSelection({ nodeIds: new Set(identities), connectionId: null });
    setFocusedId(identities[0]);
    focusElement(identities[0]);
    if (!map.nodes.length) requestAnimationFrame(() => control.fit());
    else
      control.reveal({
        id: identities[0],
        parentId: null,
        x: points[0].x,
        y: points[0].y,
      });
  };
  const remove = (nodeId: string | null) => {
    if (selection.connectionId)
      edit([{ kind: "remove-connection", connectionId: selection.connectionId }]);
    else {
      const identities = selection.nodeIds.size ? [...selection.nodeIds] : nodeId ? [nodeId] : [];
      if (!identities.length) return;
      edit(identities.map((identity) => ({ kind: "remove-node", nodeId: identity })));
      if (readerId && identities.includes(readerId)) setReaderId(null);
    }
    viewport.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  };
  const tidy = () => {
    if (tidyingRef.current || map.nodes.length < 2) return;
    const whole = selection.nodeIds.size <= 1;
    const startRevision = map.revision;
    tidyingRef.current = true;
    setTidying(true);
    void arrangeMap(map.nodes, map.connections, {
      selectedIds: whole ? null : selection.nodeIds,
      shape: control.size,
    })
      .then((operations) => {
        if (!mounted.current || revision.current !== startRevision) return;
        const batch: MapOperation[] = [
          ...operations,
          ...(whole ? [{ kind: "arranged", arranged: false } as const] : []),
        ];
        if (batch.length) edit(batch);
        if (whole)
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (mounted.current) control.open();
            }),
          );
      })
      .catch((error) => {
        if (mounted.current) workspace.fail(error);
      })
      .finally(() => {
        tidyingRef.current = false;
        if (mounted.current) setTidying(false);
      });
  };
  const takeOut = (nodeId: string) => {
    const clicked = nodes.get(nodeId);
    if (!clicked?.parentId) return;
    const chosen = selection.nodeIds.has(nodeId) ? selection.nodeIds : new Set([nodeId]);
    const roots = topMostNodes(nodes, chosen).filter((identity) =>
      Boolean(nodes.get(identity)?.parentId),
    );
    if (!roots.length) return;
    let next = [...map.nodes];
    for (const rootId of roots) {
      const node = next.find((candidate) => candidate.id === rootId);
      const parent = node?.parentId
        ? next.find((candidate) => candidate.id === node.parentId)
        : undefined;
      if (!node || !parent) continue;
      const frames = mapFrames(next);
      const destination = nearbyPlacement(next, [parent], parent.parentId);
      const box = frames.get(rootId)!;
      const dx = Math.round(destination.x - box.left);
      const dy = Math.round(destination.y - box.top);
      const moving = withContents(next, [rootId]);
      next = next.map((candidate) => {
        if (candidate.id === rootId)
          return {
            ...candidate,
            parentId: parent.parentId,
            x: candidate.x + dx,
            y: candidate.y + dy,
          };
        if (moving.has(candidate.id))
          return { ...candidate, x: candidate.x + dx, y: candidate.y + dy };
        return candidate;
      });
      if (parent.parentId) next = makeRoom(next, parent.parentId);
    }
    const operations = changeOperations(map.nodes, next);
    if (operations.length) edit([...operations, { kind: "arranged", arranged: true }]);
  };
  const putInside = (nodeId: string, containerId: string) => {
    const chosen = selection.nodeIds.has(nodeId) ? selection.nodeIds : new Set([nodeId]);
    const roots = topMostNodes(nodes, chosen);
    const next = placeInside(map.nodes, containerId, roots);
    const operations = changeOperations(map.nodes, next);
    if (operations.length) edit([...operations, { kind: "arranged", arranged: true }]);
  };
  const openReader = (nodeId: string) => {
    read(nodeId);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const reader = container.current?.querySelector<HTMLElement>(".map-reader");
        (reader?.querySelector<HTMLElement>(".map-section .native-content") ?? reader)?.focus({
          preventScroll: true,
        });
      }),
    );
  };
  const command = (identity: string, nodeId: string | null) => {
    const target = nodeId ?? (selection.nodeIds.size === 1 ? [...selection.nodeIds][0] : null);
    if (identity === "map.add-headings") setPanel({ kind: "headings", point: null });
    if (identity === "map.connect" && target) setPanel({ kind: "connect", nodeId: target });
    if (identity === "map.connections" && target) setPanel({ kind: "connections", nodeId: target });
    if (identity === "map.put-inside" && target) setPanel({ kind: "put-inside", nodeId: target });
    if (identity === "map.take-out" && target) takeOut(target);
    if (identity === "map.open-reader" && target) openReader(target);
    if (identity === "map.remove") remove(nodeId);
  };
  const handlers = useRef({ tidy, control, map });
  handlers.current = { tidy, control, map };
  useEffect(() => {
    const mapCommand = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === "map-tidy") handlers.current.tidy();
      else if (detail === "select-all" && viewport.current?.contains(document.activeElement) && !document.activeElement?.closest("input")) {
        setSelection({
          nodeIds: new Set(handlers.current.map.nodes.map((node) => node.id)),
          connectionId: null,
        });
      } else return;
      event.preventDefault();
    };
    const zoom = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      const detail = (event as CustomEvent<string>).detail;
      const { current, zoomTo } = handlers.current.control;
      const value = current.current?.zoom ?? 1;
      zoomTo(
        detail === "text-reset" ? 1 : detail === "text-larger" ? value * 1.25 : value / 1.25,
        undefined,
        true,
      );
    };
    window.addEventListener("inknb-map-command", mapCommand);
    window.addEventListener("inknb-zoom-command", zoom);
    const element = container.current!;
    const activate = (event: Event) => read((event as CustomEvent<string>).detail);
    element.addEventListener("inknb-map-node", activate);
    return () => {
      element.removeEventListener("inknb-map-node", activate);
      window.removeEventListener("inknb-map-command", mapCommand);
      window.removeEventListener("inknb-zoom-command", zoom);
    };
  }, []);
  const chooseHeading = (nodeId: string) =>
    report(
      workspace.request({ kind: "map-headings" }).then((documents) =>
        setPanel({ kind: "attach", nodeId, documents: documents as MapDocumentHeadings[] }),
      ),
    );
  const restorePoint = (pointId: string) =>
    report(workspace.mapAction(map.id, { kind: "restore-point", pointId }));
  const removeAgentChange = (pointId: string) =>
    report(
      workspace.removeAgentChange(map.id, pointId).then((kept) => {
        if (kept)
          setNotice(`Kept ${kept} later change${kept === 1 ? "" : "s"} made after the agent's.`);
      }),
    );
  const requestRestore = (pointId: string) => {
    if (map.points.find((candidate) => candidate.id === pointId)?.laterEdits)
      setPanel({ kind: "confirm-restore", pointId });
    else restorePoint(pointId);
  };
  const confirmed = panel?.kind === "confirm-restore"
    ? map.points.find((candidate) => candidate.id === panel.pointId)
    : undefined;
  const used = new Set(map.nodes.map(headingKey));
  const unconfirmed = map.nodes.filter((node) => node.matches.length > 0);
  const checkNext = () => {
    const index = unconfirmed.findIndex((node) => node.id === readerId);
    const next = unconfirmed[(index + 1) % unconfirmed.length];
    locate(next.id);
    setReaderId(next.id);
  };
  const headingsOpen = panel?.kind === "headings" || library.commandSurface === "map-headings";
  const panelNode =
    panel && "nodeId" in panel ? nodes.get(panel.nodeId) : undefined;
  const closePanel = () => {
    setPanel(null);
    if (["map-headings", "map-versions"].includes(library.commandSurface ?? ""))
      workspace.update({ commandSurface: null });
  };
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const reader = readerNode && (
    <aside className="map-reader" aria-label={`Reader: ${nodeTitle(readerNode)}`} data-overlay={narrow || undefined}
      tabIndex={-1}
    >
      {!narrow && (
        <PanelResizer
          className="aside-resizer map-reader-resizer"
          label="Resize reader"
          minimum={minimumReader}
          maximum={maximum}
          value={readerWidth}
          agentControl="map.reader.resize"
          onChange={(mapReaderWidth) => workspace.update({ mapReaderWidth })}
        />
      )}
      <MapReader
        map={map}
        node={readerNode}
        onClose={closeReader}
        onEdit={edit}
        onChooseHeading={() => chooseHeading(readerNode.id)}
        onSelectNode={(nodeId) => {
          read(nodeId);
          setFocusedId(nodeId);
          control.center(nodes.get(nodeId)!);
        }}
      />
    </aside>
  );
  return (
    <main
      ref={container}
      className="map-view"
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") return;
        const target = event.target as Element;
        if (target.closest(".map-reader") && !target.closest(".map-reader-composer")) closeReader();
        else if (target.closest(".map-connection-bar button")) {
          setSelection({ nodeIds: emptyNodes, connectionId: null });
          viewport.current?.focus({ preventScroll: true });
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      data-sidebar={library.sidebarOpen || undefined}
      style={{
        gridTemplateColumns:
          reader && !narrow ? `minmax(0, 1fr) ${readerWidth}px` : undefined,
      }}
    >
      <div className="map-stage" inert={Boolean(reader && narrow) || undefined}>
        <div className="map-toolbar" role="toolbar" aria-label="Map tools">
          {naming ? (
            <RenameField
              label="Map name"
              title={map.title}
              onCommit={(title) => report(workspace.renameMap(map.id, title))}
              onDone={() => workspace.update({ namingMap: null })}
            />
          ) : (
            <h1>
              <Button
                className="map-title"
                aria-label={`${map.title}. Press F2 to rename`}
                onDoubleClick={() => workspace.update({ namingMap: { id: map.id, surface: "map" } })}
                onKeyDown={(event) => {
                  if (event.key === "F2")
                    workspace.update({ namingMap: { id: map.id, surface: "map" } });
                  else event.continuePropagation();
                }}
              >
                {map.title}
              </Button>
            </h1>
          )}
          <div className="map-toolbar-actions">
            {unconfirmed.length > 0 && (
              <Button className="text-button map-check" data-inknb-control="map.check-headings" onPress={checkNext}>
                {unconfirmed.length} heading{unconfirmed.length === 1 ? "" : "s"} to check
              </Button>
            )}
            <IconButton icon={ListPlus} label={shortcutTooltip("Add headings", "map.add-headings", library.preferences)} agentControl="map.add-headings" tooltipPlacement="bottom" onPress={() => setPanel({ kind: "headings", point: null })} />
            <IconButton icon={Workflow} label={selection.nodeIds.size > 1 ? "Tidy selection" : "Tidy up"} tooltipPlacement="bottom" disabled={map.nodes.length < 2 || tidying} onPress={tidy} />
            <IconButton icon={Undo2} label={shortcutTooltip("Undo", "undo", library.preferences)} tooltipPlacement="bottom" disabled={!map.canUndo} onPress={() => report(workspace.mapAction(map.id, { kind: "undo" }))} />
            <IconButton icon={Redo2} label={shortcutTooltip("Redo", "redo", library.preferences)} tooltipPlacement="bottom" disabled={!map.canRedo} onPress={() => report(workspace.mapAction(map.id, { kind: "redo" }))} />
            <MenuTrigger>
              <Button className="icon-button" aria-label="Map options">
                <Ellipsis size={17} strokeWidth={1.6} aria-hidden="true" />
              </Button>
              <Popover className="space-popover" placement="bottom start" offset={8}>
                <Menu
                  className="space-menu"
                  aria-label="Map options"
                  onAction={(key) => {
                    if (key === "access")
                      report(workspace.mapAction(map.id, { kind: "access", access: map.effectiveAccess === "edit" ? "read" : "edit" }));
                    else if (key === "access-default")
                      report(workspace.mapAction(map.id, { kind: "access", access: null }));
                    else report(workspace.command(String(key)));
                  }}
                >
                  <MenuItem id="map-rename" className="space-menu-item"><span>Rename</span></MenuItem>
                  <MenuItem id="map-duplicate" className="space-menu-item"><span>Duplicate</span></MenuItem>
                  <MenuItem id="map-versions" className="space-menu-item"><span>Agent changes…</span></MenuItem>
                  <Separator className="context-menu-separator" />
                  <MenuItem id="access" className="space-menu-item" aria-label={`Agents can edit this map: ${map.effectiveAccess === "edit" ? "on" : "off"}`}>
                    <span>Agents can edit this map</span>
                    {map.effectiveAccess === "edit" && <Check size={15} aria-hidden="true" />}
                  </MenuItem>
                  {map.agentAccess !== null && (
                    <MenuItem id="access-default" className="space-menu-item"><span>Use app default for agents</span></MenuItem>
                  )}
                  <Separator className="context-menu-separator" />
                  <MenuItem id="map-delete" className="space-menu-item"><span>Move to Trash</span></MenuItem>
                </Menu>
              </Popover>
            </MenuTrigger>
          </div>
        </div>
        <MapCanvas
          map={map}
          viewport={viewport}
          control={control}
          selection={selection}
          focusedId={focusedId}
          highlighted={highlighted}
          onSelect={setSelection}
          onFocusNode={focusNode}
          onRead={read}
          onOpenDocument={(nodeId) => report(openNodeDocument(nodes.get(nodeId)!))}
          onCloseReader={closeReader}
          onEdit={edit}
          onConnect={connect}
          onCommand={command}
          onAddHeadings={(at, documentId) => setPanel({ kind: "headings", point: at, documentId })}
        />
        {!map.nodes.length && (
          <div className="map-empty">
            <p>Add headings from your documents to build a map.</p>
            <Button className="text-button map-primary" onPress={() => setPanel({ kind: "headings", point: null })}>
              Add headings
            </Button>
          </div>
        )}
        <div className="map-zoom" role="toolbar" aria-label="Zoom">
          <IconButton icon={Minus} label="Zoom out" agentControl="map.zoom-out" appearance="glyph" disabled={control.camera.zoom <= control.minimumZoom} onPress={() => control.zoomTo(control.camera.zoom / 1.25, undefined, true)} />
          <Button className="text-button" aria-label={`Zoom ${Math.round(control.camera.zoom * 100)}%. Reset to 100%`} onPress={() => control.zoomTo(1, undefined, true)}>
            {Math.round(control.camera.zoom * 100)}%
          </Button>
          <IconButton icon={Plus} label="Zoom in" agentControl="map.zoom-in" appearance="glyph" disabled={control.camera.zoom >= 2} onPress={() => control.zoomTo(control.camera.zoom * 1.25, undefined, true)} />
          <IconButton icon={Maximize} label={shortcutTooltip("Fit map", "map.fit", library.preferences)} agentControl="map.fit" appearance="glyph" disabled={!map.nodes.length} onPress={() => control.fit()} />
        </div>
        {notice && (
          <div className="map-agent-pill" role="status">
            <span>{notice}</span>
            <Button className="text-button" onPress={() => setNotice(null)}>Dismiss</Button>
          </div>
        )}
        {point && !notice && (
          <div className="map-agent-pill" role="status">
            <span>{point.agent} {point.summary}</span>
            <Button className="text-button" onPress={() => (point.removable ? removeAgentChange(point.id) : requestRestore(point.id))}>Undo</Button>
            <Button className="text-button" onPress={() => report(workspace.mapAction(map.id, { kind: "dismiss-points" }))}>Dismiss</Button>
          </div>
        )}
      </div>
      {reader && narrow && <div className="map-reader-scrim" aria-hidden="true" onPointerDown={closeReader} />}
      {reader}
      <MapHeadingPicker
        open={headingsOpen}
        map={map}
        documentId={panel?.kind === "headings" ? panel.documentId : undefined}
        onLocate={locate}
        onAdd={(headings) => addHeadings(headings, panel?.kind === "headings" ? panel.point : null)}
        onClose={closePanel}
      />
      <SearchPanel
        open={panel?.kind === "connect" && Boolean(panelNode)}
        title={`Connect ${panelNode ? nodeTitle(panelNode) : "node"} to…`}
        placeholder="Search nodes…"
        empty="Add another heading to connect."
        options={map.nodes.filter((node) => node.id !== panelNode?.id).map((node) => ({
          id: node.id,
          label: nodeTitle(node),
          detail: node.documentTitle,
          select: () => connect(panelNode!.id, node.id),
        }))}
        onClose={closePanel}
      />
      <SearchPanel
        open={panel?.kind === "connections" && Boolean(panelNode)}
        title={`Connections of ${panelNode ? nodeTitle(panelNode) : "node"}`}
        placeholder="Search connections…"
        empty="This node has no connections."
        options={map.connections.filter((connection) => connection.from === panelNode?.id || connection.to === panelNode?.id).map((connection) => ({
          id: connection.id,
          label: connectionSentence(connection, nodes),
          select: () => {
            setSelection({ nodeIds: emptyNodes, connectionId: connection.id });
            requestAnimationFrame(() => container.current?.querySelector<HTMLElement>(".map-connection-bar input")?.focus());
          },
        }))}
        onClose={closePanel}
      />
      <SearchPanel
        open={panel?.kind === "put-inside" && Boolean(panelNode)}
        title={`Put ${
          panelNode
            ? selection.nodeIds.has(panelNode.id) && selection.nodeIds.size > 1
              ? `${topMostNodes(nodes, selection.nodeIds).length} cards`
              : nodeTitle(panelNode)
            : "card"
        } inside…`}
        placeholder="Search cards…"
        empty="There are no other cards to put this inside."
        options={
          panel?.kind === "put-inside" && panelNode
            ? (() => {
                const chosen = selection.nodeIds.has(panelNode.id)
                  ? selection.nodeIds
                  : new Set([panelNode.id]);
                const excluded = withContents(map.nodes, topMostNodes(nodes, chosen));
                return map.nodes
                  .filter((candidate) => !excluded.has(candidate.id))
                  .map((candidate) => ({
                    id: candidate.id,
                    label: nodeTitle(candidate),
                    detail: candidate.documentTitle,
                    select: () => putInside(panelNode.id, candidate.id),
                  }));
              })()
            : []
        }
        onClose={closePanel}
      />
      <SearchPanel
        open={panel?.kind === "attach" && Boolean(panelNode)}
        title="Choose a heading"
        placeholder="Search headings…"
        empty="There are no unused headings in this Space."
        options={panel?.kind === "attach" ? panel.documents.flatMap((document) => document.headings
          .filter((heading) => !used.has(headingKey({ documentId: document.documentId, headingId: heading.identity })))
          .map((heading) => ({
            id: heading.identity,
            label: nodeTitle(heading),
            detail: document.title,
            select: () => edit([{ kind: "attach-node", nodeId: panel.nodeId, documentId: document.documentId, headingId: heading.identity, title: heading.title, level: heading.level, documentTitle: document.title }]),
          }))) : []}
        onClose={closePanel}
      />
      <SearchPanel
        open={library.commandSurface === "map-versions"}
        title="Agent changes"
        placeholder="Search changes…"
        empty="Agents have not changed this map."
        options={[...map.points].reverse().map((candidate) => ({
          id: candidate.id,
          label: `Restore the map before ${candidate.agent} ${candidate.summary}`,
          detail: `${time.format(new Date(candidate.createdAt))}${candidate.status === "undone" ? " · Undone" : ""}`,
          select: () => requestRestore(candidate.id),
        }))}
        onClose={closePanel}
      />
      <PanelModal
        open={panel?.kind === "confirm-restore"}
        onOpenChange={(open) => {
          if (!open) closePanel();
        }}
        className="map-confirm"
        title="Restore the earlier map?"
      >
        <PanelBody className="map-confirm-body">
          <p>
            The map changed after this agent edit. Restoring the earlier map also removes those
            later changes.{confirmed?.removable ? " Removing the agent's changes keeps them." : ""} You can
            undo either one.
          </p>
          <div className="map-confirm-actions">
            <Button className="text-button" onPress={closePanel}>Keep current map</Button>
            <Button
              className={confirmed?.removable ? "text-button" : "text-button map-primary"}
              onPress={() => {
                if (panel?.kind === "confirm-restore") restorePoint(panel.pointId);
                closePanel();
              }}
            >
              Restore earlier map
            </Button>
            {confirmed?.removable && (
              <Button
                className="text-button map-primary"
                onPress={() => {
                  removeAgentChange(confirmed.id);
                  closePanel();
                }}
              >
                Remove agent's changes
              </Button>
            )}
          </div>
        </PanelBody>
      </PanelModal>
      <p className="sr-only" role="status">{announcement}</p>
    </main>
  );
}

export default function MapView() {
  const library = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  if (!library.activeMapId) return null;
  return library.map?.id === library.activeMapId ? (
    <MapWorkspace key={library.map.id} map={library.map} />
  ) : (
    <div className="startup-state" role="status">
      Opening map…
    </div>
  );
}
