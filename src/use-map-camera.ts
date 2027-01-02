import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { nodeBounds, mapNodeHeight, mapNodeWidth } from "./map-layout";
import type { MapPoint } from "./map-layout";
import type { MapCamera } from "./maps";

export const minimumZoom = 0.25;
export const maximumZoom = 2;
const fitMargin = 72;

function clampZoom(zoom: number): number {
  return Math.min(maximumZoom, Math.max(minimumZoom, zoom));
}

export function useMapCamera(
  viewport: RefObject<HTMLDivElement | null>,
  initial: MapCamera | null,
  nodes: readonly MapPoint[],
  remember: (camera: MapCamera) => void,
) {
  const [camera, setCamera] = useState<MapCamera | null>(initial);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [animated, setAnimated] = useState(false);
  const current = useRef(camera);
  const dimensions = useRef(size);
  const points = useRef(nodes);
  points.current = nodes;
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
      const bounds = nodeBounds(points.current);
      if (!bounds) {
        apply({ x: 0, y: 0, zoom: 1 }, animate);
        return;
      }
      const { width, height } = dimensions.current;
      apply(
        {
          x: (bounds.left + bounds.right) / 2,
          y: (bounds.top + bounds.bottom) / 2,
          zoom: clampZoom(
            Math.min(
              1,
              (width - fitMargin * 2) / (bounds.right - bounds.left),
              (height - fitMargin * 2) / (bounds.bottom - bounds.top),
            ),
          ),
        },
        animate,
      );
    },
    [apply],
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
      if (!current.current && dimensions.current.width) fit(false);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit, viewport]);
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
      const next = clampZoom(zoom);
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
    (node: MapPoint) =>
      apply(
        {
          x: node.x + mapNodeWidth / 2,
          y: node.y + mapNodeHeight / 2,
          zoom: current.current?.zoom ?? 1,
        },
        true,
      ),
    [apply],
  );
  const reveal = useCallback(
    (node: MapPoint) => {
      const { x, y, zoom } = current.current ?? { x: 0, y: 0, zoom: 1 };
      const horizontal = dimensions.current.width / 2 / zoom - 24 / zoom;
      const vertical = dimensions.current.height / 2 / zoom - 64 / zoom;
      const next = {
        x: Math.min(node.x + horizontal, Math.max(node.x + mapNodeWidth - horizontal, x)),
        y: Math.min(node.y + vertical, Math.max(node.y + mapNodeHeight - vertical, y)),
        zoom,
      };
      if (next.x !== x || next.y !== y) apply(next, true);
    },
    [apply],
  );
  return {
    camera: camera ?? { x: 0, y: 0, zoom: 1 },
    size,
    animated,
    current,
    fit,
    pan,
    zoomTo,
    toWorld,
    center,
    reveal,
  };
}

export type MapCameraControl = ReturnType<typeof useMapCamera>;
