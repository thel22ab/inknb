import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { cardBounds, mapFrames, unionBounds } from "./map-layout";
import type { MapBounds, MapFrames, MapPlace, MapPoint } from "./map-layout";
import { minimumStoredZoom } from "./maps";
import type { MapCamera, MapConnection } from "./maps";

const usualMinimumZoom = 0.25;
export const maximumZoom = 2;
const fitMargin = 72;
const openFitThreshold = 0.6;
const openZoom = 0.7;

interface Size {
  width: number;
  height: number;
}

function boundsZoom(bounds: MapBounds | null, size: Size): number {
  if (!bounds || !size.width || !size.height) return 1;
  return Math.max(
    minimumStoredZoom,
    Math.min(
      1,
      (size.width - fitMargin * 2) / (bounds.right - bounds.left),
      (size.height - fitMargin * 2) / (bounds.bottom - bounds.top),
    ),
  );
}

function fittingZoom(nodes: readonly MapPlace[], size: Size): number {
  return boundsZoom(unionBounds([...mapFrames(nodes).values()]), size);
}

function lowestZoom(nodes: readonly MapPlace[], size: Size): number {
  return Math.min(usualMinimumZoom, fittingZoom(nodes, size));
}

function clampZoom(zoom: number, minimum: number): number {
  return Math.min(maximumZoom, Math.max(minimum, zoom));
}

function clampAxis(
  min: number,
  max: number,
  center: number,
  halfView: number,
  margin: number,
): number {
  const paddedMin = min - margin;
  const paddedMax = max + margin;
  if (paddedMax - paddedMin <= halfView * 2) return (min + max) / 2;
  return Math.min(paddedMax - halfView, Math.max(paddedMin + halfView, center));
}

function mainCardFrame(
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
  frames: MapFrames,
): MapBounds | null {
  if (!nodes.length) return null;
  const ids = new Set(nodes.map((node) => node.id));
  const outgoing = new Map<string, Set<string>>();
  const degree = new Map<string, number>();
  const link = (from: string, to: string) => {
    const targets = outgoing.get(from) ?? new Set<string>();
    targets.add(to);
    outgoing.set(from, targets);
  };
  for (const connection of connections) {
    if (!ids.has(connection.from) || !ids.has(connection.to)) continue;
    link(connection.from, connection.to);
    degree.set(connection.from, (degree.get(connection.from) ?? 0) + 1);
    degree.set(connection.to, (degree.get(connection.to) ?? 0) + 1);
  }
  for (const node of nodes) {
    if (node.parentId && ids.has(node.parentId)) link(node.parentId, node.id);
  }
  let best: {
    frame: MapBounds;
    reached: number;
    connections: number;
  } | null = null;
  for (const node of nodes) {
    const visited = new Set<string>([node.id]);
    const queue = [node.id];
    while (queue.length) {
      const current = queue.shift()!;
      for (const next of outgoing.get(current) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        queue.push(next);
      }
    }
    const reached = visited.size - 1;
    const connectionCount = degree.get(node.id) ?? 0;
    const frame = frames.get(node.id) ?? cardBounds(node);
    const better =
      !best ||
      reached > best.reached ||
      (reached === best.reached &&
        (connectionCount > best.connections ||
          (connectionCount === best.connections &&
            (frame.top < best.frame.top ||
              (frame.top === best.frame.top && frame.left < best.frame.left)))));
    if (better) best = { frame, reached, connections: connectionCount };
  }
  return best?.frame ?? null;
}

export function useMapCamera(
  viewport: RefObject<HTMLDivElement | null>,
  initial: MapCamera | null,
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
  remember: (camera: MapCamera) => void,
) {
  const [camera, setCamera] = useState<MapCamera | null>(initial);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [animated, setAnimated] = useState(false);
  const current = useRef(camera);
  const dimensions = useRef(size);
  const points = useRef(nodes);
  const links = useRef(connections);
  points.current = nodes;
  links.current = connections;
  const apply = useCallback(
    (next: MapCamera, animate = false) => {
      current.current = next;
      setAnimated(animate);
      setCamera(next);
      remember(next);
    },
    [remember],
  );
  const fit = useCallback(
    (animate = true) => {
      const frames = mapFrames(points.current);
      const bounds = unionBounds([...frames.values()]);
      if (!bounds) {
        apply({ x: 0, y: 0, zoom: 1 }, animate);
        return;
      }
      apply(
        {
          x: (bounds.left + bounds.right) / 2,
          y: (bounds.top + bounds.bottom) / 2,
          zoom: boundsZoom(bounds, dimensions.current),
        },
        animate,
      );
    },
    [apply],
  );
  const open = useCallback(
    (animate = true) => {
      const frames = mapFrames(points.current);
      const bounds = unionBounds([...frames.values()]);
      if (!bounds) {
        apply({ x: 0, y: 0, zoom: 1 }, animate);
        return;
      }
      if (boundsZoom(bounds, dimensions.current) >= openFitThreshold) {
        fit(animate);
        return;
      }
      const zoom = openZoom;
      const focus = mainCardFrame(points.current, links.current, frames) ?? bounds;
      const halfWidth = dimensions.current.width / 2 / zoom;
      const halfHeight = dimensions.current.height / 2 / zoom;
      const margin = fitMargin / zoom;
      apply(
        {
          x: clampAxis(
            bounds.left,
            bounds.right,
            (focus.left + focus.right) / 2,
            halfWidth,
            margin,
          ),
          y: clampAxis(
            bounds.top,
            bounds.bottom,
            (focus.top + focus.bottom) / 2,
            halfHeight,
            margin,
          ),
          zoom,
        },
        animate,
      );
    },
    [apply, fit],
  );
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      dimensions.current = {
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      };
      setSize(dimensions.current);
      if (!current.current && dimensions.current.width) open(false);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, viewport]);
  const toWorld = useCallback(
    (clientX: number, clientY: number): MapPoint => {
      const bounds = viewport.current!.getBoundingClientRect();
      const { x, y, zoom } = current.current ?? { x: 0, y: 0, zoom: 1 };
      return {
        x: x + (clientX - bounds.left - bounds.width / 2) / zoom,
        y: y + (clientY - bounds.top - bounds.height / 2) / zoom,
      };
    },
    [viewport],
  );
  const pan = useCallback(
    (horizontal: number, vertical: number, animate = false) => {
      const { x, y, zoom } = current.current ?? { x: 0, y: 0, zoom: 1 };
      apply({ x: x + horizontal / zoom, y: y + vertical / zoom, zoom }, animate);
    },
    [apply],
  );
  const zoomTo = useCallback(
    (zoom: number, at?: { clientX: number; clientY: number }, animate = false) => {
      const previous = current.current ?? { x: 0, y: 0, zoom: 1 };
      const next = clampZoom(
        zoom,
        Math.min(previous.zoom, lowestZoom(points.current, dimensions.current)),
      );
      if (!at) {
        apply({ ...previous, zoom: next }, animate);
        return;
      }
      const anchor = toWorld(at.clientX, at.clientY);
      const scale = previous.zoom / next;
      apply({
        x: anchor.x + (previous.x - anchor.x) * scale,
        y: anchor.y + (previous.y - anchor.y) * scale,
        zoom: next,
      });
    },
    [apply, toWorld],
  );
  const center = useCallback(
    (node: MapPlace) => {
      const frame = mapFrames(points.current).get(node.id) ?? cardBounds(node);
      apply(
        {
          x: (frame.left + frame.right) / 2,
          y: (frame.top + frame.bottom) / 2,
          zoom: current.current?.zoom ?? 1,
        },
        true,
      );
    },
    [apply],
  );
  const reveal = useCallback(
    (node: MapPlace) => {
      const frame = mapFrames(points.current).get(node.id) ?? cardBounds(node);
      const { x, y, zoom } = current.current ?? { x: 0, y: 0, zoom: 1 };
      const horizontal = dimensions.current.width / 2 / zoom - 24 / zoom;
      const vertical = dimensions.current.height / 2 / zoom - 64 / zoom;
      const next = {
        x: Math.min(frame.left + horizontal, Math.max(frame.right - horizontal, x)),
        y: Math.min(frame.top + vertical, Math.max(frame.bottom - vertical, y)),
        zoom,
      };
      if (next.x !== x || next.y !== y) apply(next, true);
    },
    [apply],
  );
  return {
    camera: camera ?? { x: 0, y: 0, zoom: 1 },
    minimumZoom: lowestZoom(nodes, size),
    size,
    animated,
    current,
    fit,
    open,
    pan,
    zoomTo,
    toWorld,
    center,
    reveal,
  };
}

export type MapCameraControl = ReturnType<typeof useMapCamera>;
