import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import MapConnectionBar from "./MapConnectionBar";
import { MapConnectionLabel, MapConnectionLine } from "./MapConnectionLine";
import MapNodeCard, { MapContainerFrame } from "./MapNodeCard";
import {
  containerIds,
  makeRoom,
  mapEdges,
  mapFrames,
  mapNodeHeight,
  mapNodeWidth,
  sidePoint,
} from "./map-layout";
import type { MapBounds, MapFrames, MapPlace, MapPoint } from "./map-layout";
import { showContextMenu } from "./context-menu";
import { connectionSentence, nodeTitle, withContents } from "./maps";
import type { MapOperation, MapSnapshot, ResolvedMapNode } from "./maps";
import { ShortcutResolver } from "./shortcuts";
import type { MapCameraControl } from "./use-map-camera";
import { workspace } from "./window-workspace";

export const documentTransferType = "application/x-inknb-document";
const libraryTransferType = "application/vnd.react-aria.items+json";

type Side = "top" | "right" | "bottom" | "left";

type Gesture =
  | { kind: "pan"; left: number; top: number }
  | { kind: "press"; nodeId: string; left: number; top: number; shift: boolean }
  | {
      kind: "move";
      topIds: string[];
      nodeIds: string[];
      anchorId: string;
      start: MapPoint;
      delta: MapPoint;
    }
  | { kind: "connect"; nodeId: string; side: Side; point: MapPoint; targetId: string | null }
  | {
      kind: "marquee";
      start: MapPoint;
      end: MapPoint;
      left: number;
      top: number;
      moved: boolean;
      base: ReadonlySet<string>;
    };

export interface MapSelection {
  nodeIds: ReadonlySet<string>;
  connectionId: string | null;
}

const noNodes: ReadonlySet<string> = new Set();

export function topMostNodes(
  nodes: ReadonlyMap<string, Pick<MapPlace, "parentId">>,
  identities: ReadonlySet<string>,
): string[] {
  return [...identities].filter((identity) => {
    let parentId = nodes.get(identity)?.parentId ?? null;
    const visited = new Set<string>([identity]);
    while (parentId && !visited.has(parentId)) {
      if (identities.has(parentId)) return false;
      visited.add(parentId);
      parentId = nodes.get(parentId)?.parentId ?? null;
    }
    return true;
  });
}

function nodeDepth(
  nodes: ReadonlyMap<string, Pick<MapPlace, "parentId">>,
  nodeId: string,
): number {
  let depth = 0;
  let parentId = nodes.get(nodeId)?.parentId ?? null;
  const visited = new Set<string>([nodeId]);
  while (parentId && !visited.has(parentId)) {
    depth += 1;
    visited.add(parentId);
    parentId = nodes.get(parentId)?.parentId ?? null;
  }
  return depth;
}

function shiftBounds(frame: MapBounds, delta: MapPoint): MapBounds {
  return {
    left: frame.left + delta.x,
    top: frame.top + delta.y,
    right: frame.right + delta.x,
    bottom: frame.bottom + delta.y,
  };
}

function innermostContainer(
  point: MapPoint,
  frames: MapFrames,
  containers: ReadonlySet<string>,
  depths: ReadonlyMap<string, number>,
  excluded: ReadonlySet<string>,
): string | null {
  let best: { id: string; depth: number; area: number } | null = null;
  for (const id of containers) {
    if (excluded.has(id)) continue;
    const frame = frames.get(id);
    if (!frame) continue;
    if (
      point.x < frame.left ||
      point.x > frame.right ||
      point.y < frame.top ||
      point.y > frame.bottom
    )
      continue;
    const depth = depths.get(id) ?? 0;
    const area = (frame.right - frame.left) * (frame.bottom - frame.top);
    if (!best || depth > best.depth || (depth === best.depth && area < best.area))
      best = { id, depth, area };
  }
  return best?.id ?? null;
}

function readingOrder(
  nodes: readonly ResolvedMapNode[],
  frames: MapFrames,
): ResolvedMapNode[] {
  const row = (frame: MapBounds) => Math.round(frame.top / (mapNodeHeight / 2));
  return [...nodes].sort((first, second) => {
    const firstFrame = frames.get(first.id)!;
    const secondFrame = frames.get(second.id)!;
    return row(firstFrame) - row(secondFrame) || firstFrame.left - secondFrame.left;
  });
}

function nearestInDirection(
  nodes: readonly ResolvedMapNode[],
  origin: ResolvedMapNode,
  key: string,
  frames: MapFrames,
): ResolvedMapNode | null {
  const direction = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
  }[key];
  if (!direction) return null;
  const originFrame = frames.get(origin.id)!;
  let best: { node: ResolvedMapNode; score: number } | null = null;
  for (const node of nodes) {
    if (node.id === origin.id) continue;
    const frame = frames.get(node.id)!;
    const horizontal = frame.left - originFrame.left;
    const vertical = frame.top - originFrame.top;
    const forward = horizontal * direction.x + vertical * direction.y;
    const aside = Math.abs(horizontal * direction.y) + Math.abs(vertical * direction.x);
    if (forward <= 0) continue;
    const score = forward + aside * 2;
    if (!best || score < best.score) best = { node, score };
  }
  return best?.node ?? null;
}

export default function MapCanvas({
  map,
  viewport,
  control,
  selection,
  focusedId,
  highlighted,
  onSelect,
  onFocusNode,
  onRead,
  onOpenDocument,
  onCloseReader,
  onEdit,
  onConnect,
  onCommand,
  onAddHeadings,
}: {
  map: MapSnapshot;
  viewport: RefObject<HTMLDivElement | null>;
  control: MapCameraControl;
  selection: MapSelection;
  focusedId: string | null;
  highlighted: { nodeIds: ReadonlySet<string>; connectionIds: ReadonlySet<string> };
  onSelect: (selection: MapSelection) => void;
  onFocusNode: (nodeId: string, options?: { read?: boolean }) => void;
  onRead: (nodeId: string) => void;
  onOpenDocument: (nodeId: string) => void;
  onCloseReader: () => boolean;
  onEdit: (operations: MapOperation[]) => void;
  onConnect: (from: string, to: string) => void;
  onCommand: (command: string, nodeId: string | null) => void;
  onAddHeadings: (point: MapPoint, documentId?: string) => void;
}) {
  const { camera, size, animated } = control;
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [space, setSpace] = useState(false);
  const [editing, setEditing] = useState(0);
  const [dropping, setDropping] = useState(false);
  const shortcuts = useRef(new ShortcutResolver());
  const nodes = useMemo(() => new Map(map.nodes.map((node) => [node.id, node])), [map.nodes]);
  const containers = useMemo(() => containerIds(map.nodes), [map.nodes]);
  const depths = useMemo(
    () => new Map(map.nodes.map((node) => [node.id, nodeDepth(nodes, node.id)])),
    [map.nodes, nodes],
  );
  const orderedContainers = useMemo(
    () =>
      map.nodes
        .filter((node) => containers.has(node.id))
        .sort((first, second) => (depths.get(first.id) ?? 0) - (depths.get(second.id) ?? 0)),
    [map.nodes, containers, depths],
  );
  const plainNodes = useMemo(
    () => map.nodes.filter((node) => !containers.has(node.id)),
    [map.nodes, containers],
  );
  const contentCounts = useMemo(
    () =>
      new Map(
        orderedContainers.map((node) => [node.id, withContents(map.nodes, [node.id]).size - 1]),
      ),
    [map.nodes, orderedContainers],
  );
  const settledFrames = useMemo(() => mapFrames(map.nodes), [map.nodes]);
  const settledEdges = useMemo(
    () => mapEdges(map.nodes, map.connections, settledFrames, true),
    [map.nodes, map.connections, settledFrames],
  );
  const moving = gesture?.kind === "move" ? gesture : null;
  const movingIds = useMemo(
    () => (moving ? new Set(moving.nodeIds) : noNodes),
    [moving?.nodeIds],
  );
  const displayNodes = useMemo(
    () =>
      moving
        ? map.nodes.map((node) =>
            movingIds.has(node.id)
              ? { ...node, x: node.x + moving.delta.x, y: node.y + moving.delta.y }
              : node,
          )
        : map.nodes,
    [map.nodes, moving, movingIds],
  );
  const positions = useMemo(
    () => new Map(displayNodes.map((node) => [node.id, node])),
    [displayNodes],
  );
  const displayFrames = useMemo(() => {
    if (!moving) return settledFrames;
    const next = new Map<string, MapBounds>();
    for (const [id, frame] of settledFrames)
      next.set(id, movingIds.has(id) ? shiftBounds(frame, moving.delta) : frame);
    return next;
  }, [moving, movingIds, settledFrames]);
  const dropTargetId = useMemo(() => {
    if (!moving) return null;
    const frame = displayFrames.get(moving.anchorId);
    if (!frame) return null;
    const center = { x: (frame.left + frame.right) / 2, y: (frame.top + frame.bottom) / 2 };
    const target = innermostContainer(center, settledFrames, containers, depths, movingIds);
    if (!target) return null;
    return moving.topIds.some((id) => (nodes.get(id)?.parentId ?? null) !== target)
      ? target
      : null;
  }, [moving, displayFrames, settledFrames, containers, depths, movingIds, nodes]);
  const edges = useMemo(() => {
    if (!moving) return settledEdges;
    const touching = map.connections.filter(
      (connection) => movingIds.has(connection.from) || movingIds.has(connection.to),
    );
    if (!touching.length) return settledEdges;
    const updated = new Map(
      mapEdges(displayNodes, touching, displayFrames, false).map((edge) => [
        edge.connection.id,
        edge,
      ]),
    );
    return settledEdges.map((edge) => updated.get(edge.connection.id) ?? edge);
  }, [moving, movingIds, map.connections, settledEdges, displayNodes, displayFrames]);
  const counts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const connection of map.connections)
      for (const identity of [connection.from, connection.to])
        counts.set(identity, (counts.get(identity) ?? 0) + 1);
    return counts;
  }, [map.connections]);
  const contexts = useMemo(() => {
    const multiDocument = new Set(map.nodes.map((node) => node.documentId)).size > 1;
    const titles = new Map<string, number>();
    const key = (node: ResolvedMapNode) => JSON.stringify([node.documentId, nodeTitle(node)]);
    for (const node of map.nodes) titles.set(key(node), (titles.get(key(node)) ?? 0) + 1);
    return new Map(
      map.nodes.map((node) => {
        const repeated = (titles.get(key(node)) ?? 0) > 1;
        if (!multiDocument && !repeated) return [node.id, ""];
        return [
          node.id,
          [
            multiDocument ? node.documentTitle : null,
            repeated && node.parentTitle !== node.documentTitle ? node.parentTitle : null,
            repeated ? node.occurrence : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ];
      }),
    );
  }, [map.nodes]);
  const marqueeIds = useMemo(() => {
    if (gesture?.kind !== "marquee" || !gesture.moved) return null;
    const left = Math.min(gesture.start.x, gesture.end.x);
    const right = Math.max(gesture.start.x, gesture.end.x);
    const top = Math.min(gesture.start.y, gesture.end.y);
    const bottom = Math.max(gesture.start.y, gesture.end.y);
    return new Set([
      ...gesture.base,
      ...map.nodes
        .filter((node) => {
          const frame = settledFrames.get(node.id)!;
          if (containers.has(node.id))
            return (
              frame.left >= left &&
              frame.right <= right &&
              frame.top >= top &&
              frame.bottom <= bottom
            );
          return (
            frame.left < right &&
            frame.right > left &&
            frame.top < bottom &&
            frame.bottom > top
          );
        })
        .map((node) => node.id),
    ]);
  }, [gesture, map.nodes, settledFrames, containers]);
  const selectedIds = marqueeIds ?? selection.nodeIds;
  const selectedEdge = edges.find((edge) => edge.connection.id === selection.connectionId);
  const emphasized = useMemo(
    () => withContents(map.nodes, selectedIds),
    [map.nodes, selectedIds],
  );
  const dimmed = (identity: string, from: string, to: string) =>
    selection.connectionId
      ? identity !== selection.connectionId
      : emphasized.size > 0 && !emphasized.has(from) && !emphasized.has(to);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let pinch: number | null = null;
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest(".map-connection-bar")) return;
      event.preventDefault();
      if (pinch !== null) return;
      const scale = event.deltaMode === 1 ? 16 : 1;
      if (event.metaKey || event.ctrlKey)
        control.zoomTo(
          control.current.current!.zoom * Math.exp(-event.deltaY * scale * 0.005),
          event,
        );
      else control.pan(event.deltaX * scale, event.deltaY * scale);
    };
    const gestureEvent = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      if (event.type === "gesturestart") pinch = control.current.current?.zoom ?? 1;
      if (event.type === "gesturechange" && pinch !== null)
        control.zoomTo(pinch * scale, { clientX, clientY });
      if (event.type === "gestureend") pinch = null;
    };
    element.addEventListener("wheel", wheel, { passive: false });
    for (const name of ["gesturestart", "gesturechange", "gestureend"])
      element.addEventListener(name, gestureEvent, { passive: false });
    return () => {
      element.removeEventListener("wheel", wheel);
      for (const name of ["gesturestart", "gesturechange", "gestureend"])
        element.removeEventListener(name, gestureEvent);
    };
  }, [control.zoomTo, control.pan, control.current, viewport]);

  useEffect(() => {
    const release = (event: globalThis.KeyboardEvent) => {
      if (event.code === "Space") setSpace(false);
    };
    const blur = () => setSpace(false);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const nodeAt = (target: EventTarget | null) =>
    target instanceof Element
      ? (target.closest<HTMLElement>("[data-map-node]")?.dataset.mapNode ?? null)
      : null;
  const connectionAt = (target: EventTarget | null) =>
    target instanceof Element
      ? (target.closest<HTMLElement | SVGElement>("[data-map-connection]")?.dataset
          .mapConnection ?? null)
      : null;

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button > 1) return;
    const nodeId = nodeAt(event.target);
    const connectionId = connectionAt(event.target);
    const point = control.toWorld(event.clientX, event.clientY);
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement && !nodeId)
      viewport.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    if (event.button === 1 || space) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setGesture({ kind: "pan", left: event.clientX, top: event.clientY });
      return;
    }
    if (connectionId) {
      setEditing(0);
      onSelect({ nodeIds: noNodes, connectionId });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const side = (event.target as Element).closest<HTMLElement>("[data-map-handle]")?.dataset
      .mapHandle as Side | undefined;
    if (nodeId && side) {
      setGesture({ kind: "connect", nodeId, side, point, targetId: null });
      return;
    }
    if (nodeId) {
      onFocusNode(nodeId);
      setGesture({
        kind: "press",
        nodeId,
        left: event.clientX,
        top: event.clientY,
        shift: event.shiftKey,
      });
      return;
    }
    setGesture({
      kind: "marquee",
      start: point,
      end: point,
      left: event.clientX,
      top: event.clientY,
      moved: false,
      base: event.shiftKey ? selection.nodeIds : noNodes,
    });
  };

  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!gesture) return;
    if (!event.buttons) {
      setGesture(null);
      return;
    }
    const point = control.toWorld(event.clientX, event.clientY);
    if (gesture.kind === "pan") {
      control.pan(gesture.left - event.clientX, gesture.top - event.clientY);
      setGesture({ ...gesture, left: event.clientX, top: event.clientY });
    }
    if (gesture.kind === "press") {
      if (Math.hypot(event.clientX - gesture.left, event.clientY - gesture.top) < 4) return;
      const chosen = selection.nodeIds.has(gesture.nodeId)
        ? selection.nodeIds
        : new Set([gesture.nodeId]);
      if (!selection.nodeIds.has(gesture.nodeId))
        onSelect({ nodeIds: chosen, connectionId: null });
      const topIds = topMostNodes(nodes, chosen);
      const nodeIds = [...withContents(map.nodes, topIds)];
      const anchorId = topIds.includes(gesture.nodeId) ? gesture.nodeId : topIds[0];
      const start = control.toWorld(gesture.left, gesture.top);
      setGesture({
        kind: "move",
        topIds,
        nodeIds,
        anchorId,
        start,
        delta: { x: point.x - start.x, y: point.y - start.y },
      });
    }
    if (gesture.kind === "move")
      setGesture({
        ...gesture,
        delta: { x: point.x - gesture.start.x, y: point.y - gesture.start.y },
      });
    if (gesture.kind === "connect") {
      const targetId = nodeAt(document.elementFromPoint(event.clientX, event.clientY));
      setGesture({
        ...gesture,
        point,
        targetId: targetId === gesture.nodeId ? null : targetId,
      });
    }
    if (gesture.kind === "marquee")
      setGesture({
        ...gesture,
        end: point,
        moved:
          gesture.moved ||
          Math.hypot(event.clientX - gesture.left, event.clientY - gesture.top) >= 4,
      });
  };

  const pointerUp = () => {
    if (!gesture) return;
    setGesture(null);
    if (gesture.kind === "press") {
      if (gesture.shift) {
        const nodeIds = new Set(selection.nodeIds);
        if (!nodeIds.delete(gesture.nodeId)) nodeIds.add(gesture.nodeId);
        onSelect({ nodeIds, connectionId: null });
      } else onRead(gesture.nodeId);
    }
    if (gesture.kind === "move" && (gesture.delta.x || gesture.delta.y)) {
      const movedSet = new Set(gesture.nodeIds);
      const nextParents = new Map<string, string | null>();
      for (const topId of gesture.topIds) {
        const node = nodes.get(topId);
        const frame = settledFrames.get(topId);
        if (!node || !frame) continue;
        const shifted = shiftBounds(frame, gesture.delta);
        const center = {
          x: (shifted.left + shifted.right) / 2,
          y: (shifted.top + shifted.bottom) / 2,
        };
        const nextParent = innermostContainer(
          center,
          settledFrames,
          containers,
          depths,
          movedSet,
        );
        if (nextParent !== node.parentId) {
          nextParents.set(topId, nextParent);
        }
      }
      let nextNodes = map.nodes.map((node) => {
        const moved = movedSet.has(node.id);
        const parentChanged = nextParents.has(node.id);
        if (!moved && !parentChanged) return node;
        return {
          ...node,
          x: moved ? Math.round(node.x + gesture.delta.x) : node.x,
          y: moved ? Math.round(node.y + gesture.delta.y) : node.y,
          parentId: parentChanged ? nextParents.get(node.id)! : node.parentId,
        };
      });
      const remaining = containerIds(nextNodes);
      for (const [topId, parentId] of nextParents) {
        const previous = nodes.get(topId)!.parentId;
        if (parentId || (previous && !remaining.has(previous)))
          nextNodes = makeRoom(nextNodes, topId);
      }
      const operations: MapOperation[] = [];
      for (const node of nextNodes) {
        const previous = nodes.get(node.id);
        if (!previous) continue;
        if (node.parentId !== previous.parentId)
          operations.push({ kind: "set-parent", nodeId: node.id, parentId: node.parentId });
        if (node.x !== previous.x || node.y !== previous.y)
          operations.push({ kind: "move-node", nodeId: node.id, x: node.x, y: node.y });
      }
      if (operations.length) onEdit([...operations, { kind: "arranged", arranged: true }]);
    }
    if (gesture.kind === "connect" && gesture.targetId)
      onConnect(gesture.nodeId, gesture.targetId);
    if (gesture.kind === "marquee") {
      if (gesture.moved) onSelect({ nodeIds: marqueeIds ?? noNodes, connectionId: null });
      else {
        onSelect({ nodeIds: gesture.base, connectionId: null });
        if (!gesture.base.size) onCloseReader();
      }
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest("input, textarea")) return;
    const nodeId = nodeAt(event.target);
    const node = nodeId ? nodes.get(nodeId) : null;
    if (event.key === "Escape") {
      if (gesture) setGesture(null);
      else if (!onCloseReader() && (selection.nodeIds.size || selection.connectionId))
        onSelect({ nodeIds: noNodes, connectionId: null });
      else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.code === "Space" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      setSpace(true);
      return;
    }
    if (event.key.startsWith("Arrow") && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      const horizontal = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      const vertical = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (event.shiftKey && node) {
        const distance = event.altKey ? 4 : 16;
        const selected = selection.nodeIds.has(node.id) ? selection.nodeIds : [node.id];
        const identities = withContents(map.nodes, selected);
        onEdit([
          ...[...identities].flatMap((identity): MapOperation[] => {
            const moved = nodes.get(identity);
            return moved
              ? [
                  {
                    kind: "move-node",
                    nodeId: identity,
                    x: moved.x + horizontal * distance,
                    y: moved.y + vertical * distance,
                  },
                ]
              : [];
          }),
          { kind: "arranged", arranged: true },
        ]);
        return;
      }
      if (node && !event.altKey) {
        const next = nearestInDirection(map.nodes, node, event.key, settledFrames);
        if (next) onFocusNode(next.id, { read: true });
        return;
      }
      control.pan(horizontal * 64, vertical * 64, true);
      return;
    }
    shortcuts.current.handle(
      event.nativeEvent,
      workspace.getSnapshot().preferences,
      "map",
      (command) => {
        if (command === "map.next" || command === "map.previous") {
          const ordered = readingOrder(map.nodes, settledFrames);
          if (!ordered.length) return;
          const index = ordered.findIndex((candidate) => candidate.id === nodeId);
          const next =
            index < 0
              ? 0
              : (index + (command === "map.next" ? 1 : -1) + ordered.length) % ordered.length;
          onFocusNode(ordered[next].id, { read: true });
          return;
        }
        if (command === "map.fit") return control.fit();
        if (command === "map.open-document" || command === "map.open-reader") {
          if (!nodeId) return false;
          if (command === "map.open-document") onOpenDocument(nodeId);
          else onCommand(command, nodeId);
          return;
        }
        onCommand(command, nodeId);
      },
    );
  };

  const drop = (event: React.DragEvent<HTMLDivElement>) => {
    const types = [...event.dataTransfer.types];
    if (!types.includes(documentTransferType) && !types.includes(libraryTransferType)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type !== "drop") {
      event.dataTransfer.dropEffect = "move";
      setDropping(true);
      return;
    }
    setDropping(false);
    let documentId = event.dataTransfer.getData(documentTransferType);
    if (!documentId)
      try {
        documentId = JSON.parse(event.dataTransfer.getData(libraryTransferType))[0]?.[
          documentTransferType
        ];
      } catch {
        return;
      }
    if (workspace.getSnapshot().documents.some((entry) => entry.id === documentId))
      onAddHeadings(control.toWorld(event.clientX, event.clientY), documentId);
  };

  const parentLabel = (node: ResolvedMapNode) => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    return parent ? nodeTitle(parent) : null;
  };
  const scene = `translate(${size.width / 2 - camera.x * camera.zoom}px, ${size.height / 2 - camera.y * camera.zoom}px) scale(${camera.zoom})`;
  const grid = 24 * camera.zoom;
  const connecting = gesture?.kind === "connect" ? gesture : null;
  const origin = connecting && displayFrames.get(connecting.nodeId);
  const start = connecting && origin ? sidePoint(origin, connecting.side) : null;
  const firstNodeId = map.nodes[0]?.id ?? null;
  const tabStop = focusedId && nodes.has(focusedId) ? focusedId : firstNodeId;
  return (
    <div
      ref={viewport}
      className="map-canvas"
      role="listbox"
      aria-label={`${map.title}, map with ${map.nodes.length} node${map.nodes.length === 1 ? "" : "s"}`}
      aria-multiselectable="true"
      tabIndex={0}
      data-shortcut-scope="map"
      data-detail={camera.zoom < 0.2 ? "overview" : camera.zoom < 0.45 ? "far" : undefined}
      data-inknb-control="map.canvas"
      data-panning={gesture?.kind === "pan" || undefined}
      data-space={space || undefined}
      data-connecting={Boolean(connecting) || undefined}
      data-dropping={dropping || undefined}
      style={{
        backgroundSize: `${grid}px ${grid}px`,
        backgroundPosition: `${size.width / 2 - camera.x * camera.zoom}px ${size.height / 2 - camera.y * camera.zoom}px`,
        "--map-grid-opacity": `${Math.round(Math.min(1, Math.max(0, (camera.zoom - 0.25) / 0.25)) * 100)}%`,
      } as React.CSSProperties}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={() => setGesture(null)}
      onKeyDown={keyDown}
      onDoubleClick={(event) => {
        const connectionId = connectionAt(event.target);
        if (connectionId) setEditing((value) => value + 1);
        else if (!nodeAt(event.target))
          onAddHeadings(control.toWorld(event.clientX, event.clientY));
      }}
      onContextMenu={(event) => {
        const nodeId = nodeAt(event.target);
        if (!nodeId) return;
        event.preventDefault();
        const node = nodes.get(nodeId);
        const parent = node?.parentId ? nodes.get(node.parentId) : undefined;
        const bounds = (event.target as Element).getBoundingClientRect();
        const keyboard = event.clientX === 0 && event.clientY === 0;
        void showContextMenu({
          left: keyboard ? bounds.left : event.clientX,
          top: keyboard ? bounds.bottom : event.clientY,
          copy: false,
          actions: [
            { text: "Read section", action: () => onRead(nodeId) },
            { text: "Open in document", action: () => onOpenDocument(nodeId) },
            { text: "Connect to…", action: () => onCommand("map.connect", nodeId) },
            { text: "Show connections…", action: () => onCommand("map.connections", nodeId) },
            { text: "Put inside…", action: () => onCommand("map.put-inside", nodeId) },
            ...(parent
              ? [
                  {
                    text: `Take out of ${nodeTitle(parent)}`,
                    action: () => onCommand("map.take-out", nodeId),
                  },
                ]
              : []),
            { text: "Remove from map", action: () => onEdit([{ kind: "remove-node", nodeId }]) },
          ],
        }).catch((error) => workspace.fail(error));
      }}
      onDragEnter={drop}
      onDragOver={drop}
      onDrop={drop}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
    >
      <div className="map-scene" data-animated={animated || undefined} style={{ transform: scene }}>
        {orderedContainers.map((node) => (
          <MapContainerFrame
            key={node.id}
            node={node}
            frame={displayFrames.get(node.id)!}
            selected={selectedIds.has(node.id)}
            focusable={node.id === tabStop}
            targeted={connecting?.targetId === node.id || dropTargetId === node.id}
            highlighted={highlighted.nodeIds.has(node.id)}
            moving={movingIds.has(node.id)}
            contentCount={contentCounts.get(node.id) ?? 0}
            connectionCount={counts.get(node.id) ?? 0}
            parentLabel={parentLabel(node)}
          />
        ))}
        <svg className="map-connections" aria-hidden="true">
          {edges.map(({ connection, path, arrows }) => (
            <MapConnectionLine
              key={connection.id}
              identity={connection.id}
              path={path}
              arrows={arrows.join("")}
              selected={connection.id === selection.connectionId}
              dimmed={dimmed(connection.id, connection.from, connection.to)}
              highlighted={highlighted.connectionIds.has(connection.id)}
            />
          ))}
          {connecting && start && (
            <path
              className="map-connection-draft"
              d={`M${start.x},${start.y}L${connecting.point.x},${connecting.point.y}`}
            />
          )}
        </svg>
        {edges.map(({ connection, label }) =>
          connection.label ? (
            <MapConnectionLabel
              key={connection.id}
              identity={connection.id}
              label={connection.label}
              x={label.x}
              y={label.y}
              selected={connection.id === selection.connectionId}
              dimmed={dimmed(connection.id, connection.from, connection.to)}
              highlighted={highlighted.connectionIds.has(connection.id)}
            />
          ) : null,
        )}
        {plainNodes.map((node) => {
          const position = positions.get(node.id)!;
          const left = size.width / 2 + (position.x - camera.x) * camera.zoom;
          const top = size.height / 2 + (position.y - camera.y) * camera.zoom;
          const offscreen =
            left + mapNodeWidth * camera.zoom < -size.width / 2 ||
            left > size.width * 1.5 ||
            top + mapNodeHeight * camera.zoom < -size.height / 2 ||
            top > size.height * 1.5;
          return (
            <MapNodeCard
              key={node.id}
              offscreen={offscreen}
              node={node}
              x={position.x}
              y={position.y}
              selected={selectedIds.has(node.id)}
              focusable={node.id === tabStop}
              targeted={connecting?.targetId === node.id}
              highlighted={highlighted.nodeIds.has(node.id)}
              moving={movingIds.has(node.id)}
              connectionCount={counts.get(node.id) ?? 0}
              context={contexts.get(node.id)!}
              parentLabel={parentLabel(node)}
            />
          );
        })}
        {gesture?.kind === "marquee" && gesture.moved && (
          <div
            className="map-marquee"
            style={{
              left: Math.min(gesture.start.x, gesture.end.x),
              top: Math.min(gesture.start.y, gesture.end.y),
              width: Math.abs(gesture.end.x - gesture.start.x),
              height: Math.abs(gesture.end.y - gesture.start.y),
            }}
          />
        )}
      </div>
      {selectedEdge && (
        <MapConnectionBar
          key={selectedEdge.connection.id}
          connection={selectedEdge.connection}
          description={connectionSentence(selectedEdge.connection, nodes)}
          left={Math.min(
            Math.max(0, size.width - 180),
            Math.max(180, size.width / 2 + (selectedEdge.label.x - camera.x) * camera.zoom),
          )}
          top={Math.max(
            108,
            size.height / 2 + (selectedEdge.label.y - camera.y) * camera.zoom,
          )}
          editing={editing}
          onEdit={onEdit}
          onDone={() => viewport.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)}
        />
      )}
    </div>
  );
}
