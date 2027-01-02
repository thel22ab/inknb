import { holds } from "./maps";
import type { MapConnection, MapRoute } from "./maps";
import { blocked, corners, encounter, roundedPath, routeAround, sharedTrack } from "./map-routing";

export const mapNodeWidth = 220;
export const mapNodeHeight = 104;
export const mapColumnGap = 100;
export const mapRowGap = 36;
export const mapContainerInset = 20;
export const mapContainerHeader = 44;
export const mapLabelWidth = 160;
export const mapLabelHeight = 22;

const portGap = 18;
const routeClearance = 12;
const clearances = [12, 9, 6, 15, 18];
const tightClearances = [4, 1];
const laneOffsets = [0, 8, -8, 16, -16, 24, -24, 32, -32];
const carefulConnections = 300;

export interface MapPoint {
  x: number;
  y: number;
}

export interface MapPlace extends MapPoint {
  id: string;
  parentId: string | null;
  title?: string;
}

export interface MapBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type MapFrames = ReadonlyMap<string, MapBounds>;

export interface MapEdge {
  connection: MapConnection;
  points: MapPoint[];
  path: string;
  label: MapPoint;
  arrows: string[];
}

export function cardBounds(point: MapPoint): MapBounds {
  return {
    left: point.x,
    top: point.y,
    right: point.x + mapNodeWidth,
    bottom: point.y + mapNodeHeight,
  };
}

export function unionBounds(bounds: readonly MapBounds[]): MapBounds | null {
  if (!bounds.length) return null;
  const union = { ...bounds[0] };
  for (const box of bounds) {
    union.left = Math.min(union.left, box.left);
    union.top = Math.min(union.top, box.top);
    union.right = Math.max(union.right, box.right);
    union.bottom = Math.max(union.bottom, box.bottom);
  }
  return union;
}

export function boundsOverlap(first: MapBounds, second: MapBounds, gap = 0): boolean {
  return (
    first.left < second.right + gap &&
    second.left < first.right + gap &&
    first.top < second.bottom + gap &&
    second.top < first.bottom + gap
  );
}

export function containerBounds(contents: readonly MapBounds[]): MapBounds | null {
  const union = unionBounds(contents);
  return (
    union && {
      left: union.left - mapContainerInset,
      top: union.top - mapContainerHeader,
      right: union.right + mapContainerInset,
      bottom: union.bottom + mapContainerInset,
    }
  );
}

export function containerIds(nodes: readonly Pick<MapPlace, "parentId">[]): Set<string> {
  return new Set(nodes.flatMap((node) => node.parentId ?? []));
}

export function mapFrames(nodes: readonly MapPlace[]): Map<string, MapBounds> {
  const contents = new Map<string, MapPlace[]>();
  for (const node of nodes)
    if (node.parentId)
      contents.set(node.parentId, [...(contents.get(node.parentId) ?? []), node]);
  const frames = new Map<string, MapBounds>();
  const measure = (node: MapPlace): MapBounds => {
    const saved = frames.get(node.id);
    if (saved) return saved;
    frames.set(node.id, cardBounds(node));
    const frame = containerBounds((contents.get(node.id) ?? []).map(measure));
    if (frame) frames.set(node.id, frame);
    return frames.get(node.id)!;
  };
  nodes.forEach(measure);
  return frames;
}

export function nodeBounds(nodes: readonly MapPlace[]): MapBounds | null {
  return unionBounds([...mapFrames(nodes).values()]);
}

function occupied(
  frames: readonly MapBounds[],
  point: MapPoint,
  width = mapNodeWidth,
  height = mapNodeHeight,
): boolean {
  const area = {
    left: point.x,
    top: point.y,
    right: point.x + width,
    bottom: point.y + height,
  };
  return frames.some((frame) => boundsOverlap(frame, area, mapRowGap));
}

export function gridPlacement(
  nodes: readonly MapPlace[],
  count: number,
  center: MapPoint,
): MapPoint[] {
  const frames = [...mapFrames(nodes).values()];
  const columns = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / columns);
  const width = columns * (mapNodeWidth + mapRowGap) - mapRowGap;
  const height = rows * (mapNodeHeight + mapRowGap) - mapRowGap;
  const grid = Array.from({ length: count }, (_, index) => ({
    x: Math.round(center.x - width / 2 + (index % columns) * (mapNodeWidth + mapRowGap)),
    y: Math.round(
      center.y - height / 2 + Math.floor(index / columns) * (mapNodeHeight + mapRowGap),
    ),
  }));
  const step = mapNodeHeight + mapRowGap;
  for (let ring = 0; ring <= nodes.length + 1; ring += 1) {
    const offsets = ring
      ? [
          { x: 0, y: ring * step },
          { x: ring * step, y: 0 },
          { x: 0, y: -ring * step },
          { x: -ring * step, y: 0 },
          { x: ring * step, y: ring * step },
          { x: -ring * step, y: ring * step },
        ]
      : [{ x: 0, y: 0 }];
    for (const offset of offsets) {
      const moved = grid.map((point) => ({
        x: point.x + offset.x,
        y: point.y + offset.y,
      }));
      if (!moved.some((point) => occupied(frames, point))) return moved;
    }
  }
  return openPlacement(nodes, count);
}

export function openPlacement(nodes: readonly MapPlace[], count: number): MapPoint[] {
  const bounds = nodeBounds(nodes);
  const left = bounds ? bounds.right + mapColumnGap : 0;
  const top = bounds?.top ?? 0;
  return Array.from({ length: count }, (_, index) => ({
    x: left + Math.floor(index / 6) * (mapNodeWidth + mapRowGap),
    y: top + (index % 6) * (mapNodeHeight + mapRowGap),
  }));
}

export function nearbyPlacement(
  nodes: readonly MapPlace[],
  neighbours: readonly MapPlace[],
  containerId: string | null = null,
  size = { width: mapNodeWidth, height: mapNodeHeight },
): MapPoint {
  if (!neighbours.length) return openPlacement(nodes, 1)[0];
  const frames = mapFrames(nodes);
  const places = new Map(nodes.map((node) => [node.id, node]));
  const taken = [...frames].flatMap(([identity, frame]) =>
    identity === containerId || (containerId && holds(places, identity, containerId))
      ? []
      : [frame],
  );
  const origin = frames.get(neighbours[0].id) ?? cardBounds(neighbours[0]);
  for (let column = 0; column < 4; column += 1)
    for (let row = 0; row < 12; row += 1) {
      const point = {
        x: origin.right + mapColumnGap + column * (mapNodeWidth + mapColumnGap),
        y:
          origin.top +
          (row % 2 ? -1 : 1) * Math.ceil(row / 2) * (mapNodeHeight + mapRowGap),
      };
      if (!occupied(taken, point, size.width, size.height)) return point;
    }
  return openPlacement(nodes, 1)[0];
}

function shifted<Place extends MapPlace>(
  nodes: readonly Place[],
  identity: string,
  offset: MapPoint,
): Place[] {
  const moving = new Set([identity]);
  for (let size = 0; size !== moving.size; ) {
    size = moving.size;
    for (const node of nodes) if (node.parentId && moving.has(node.parentId)) moving.add(node.id);
  }
  return nodes.map((node) =>
    moving.has(node.id) ? { ...node, x: node.x + offset.x, y: node.y + offset.y } : node,
  );
}

export function makeRoom<Place extends MapPlace>(
  nodes: readonly Place[],
  anchorId: string,
): Place[] {
  let places = [...nodes];
  let anchor: string | null = anchorId;
  while (anchor) {
    const parentId: string | null = places.find((node) => node.id === anchor)?.parentId ?? null;
    const frames = mapFrames(places);
    const settled = new Map([[anchor, frames.get(anchor)!]]);
    const siblings = places.filter((node) => node.parentId === parentId);
    for (const fixed of settled.values())
      for (const { id } of siblings) {
        const origin = frames.get(id)!;
        if (settled.has(id) || !boundsOverlap(fixed, origin, mapContainerInset)) continue;
        let box = origin;
        for (let blocker: MapBounds | undefined = fixed; blocker; ) {
          const across = Math.round(blocker.right + mapRowGap - box.left);
          const down = Math.round(blocker.bottom + mapRowGap - box.top);
          const offset = across <= down ? { x: across, y: 0 } : { x: 0, y: down };
          box = {
            left: box.left + offset.x,
            top: box.top + offset.y,
            right: box.right + offset.x,
            bottom: box.bottom + offset.y,
          };
          const moved = box;
          blocker = [...settled.values()].find((other) =>
            boundsOverlap(other, moved, mapContainerInset),
          );
        }
        places = shifted(places, id, { x: box.left - origin.left, y: box.top - origin.top });
        settled.set(id, box);
      }
    anchor = parentId;
  }
  return places;
}

export function placeInside<Place extends MapPlace>(
  nodes: readonly Place[],
  containerId: string,
  identities: readonly string[],
  room = true,
): Place[] {
  let places = [...nodes];
  const moving = new Set(identities);
  const frames = mapFrames(places);
  const residents = places.filter(
    (node) => node.parentId === containerId && !moving.has(node.id),
  );
  const container = places.find((node) => node.id === containerId);
  if (!container) return places;
  const area = unionBounds(residents.map((node) => frames.get(node.id)!));
  const left = area ? area.left : container.x + mapContainerInset;
  let top = area ? area.bottom + mapRowGap : container.y + mapContainerHeader;
  for (const identity of identities) {
    const frame = frames.get(identity);
    if (!frame) continue;
    places = places.map((node) =>
      node.id === identity ? { ...node, parentId: containerId } : node,
    );
    places = shifted(places, identity, {
      x: Math.round(left - frame.left),
      y: Math.round(top - frame.top),
    });
    top += frame.bottom - frame.top + mapRowGap;
  }
  return room ? makeRoom(places, containerId) : places;
}

type Side = "left" | "right" | "top" | "bottom";

const directions: Record<Side, MapPoint> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

function facingSides(from: MapBounds, to: MapBounds): [Side, Side] {
  const gaps = [
    { gap: to.left - from.right, sides: ["right", "left"] },
    { gap: from.left - to.right, sides: ["left", "right"] },
    { gap: to.top - from.bottom, sides: ["bottom", "top"] },
    { gap: from.top - to.bottom, sides: ["top", "bottom"] },
  ] satisfies { gap: number; sides: [Side, Side] }[];
  const across = gaps.slice(0, 2).sort((first, second) => second.gap - first.gap)[0];
  const down = gaps.slice(2).sort((first, second) => second.gap - first.gap)[0];
  if (across.gap >= routeClearance * 2) return across.sides;
  return down.gap > across.gap ? down.sides : across.sides;
}

export function sidePoint(frame: MapBounds, side: Side, offset = 0): MapPoint {
  const direction = directions[side];
  const width = frame.right - frame.left;
  const height = frame.bottom - frame.top;
  return {
    x: frame.left + (width * (1 + direction.x)) / 2 + (direction.y ? offset : 0),
    y: frame.top + (height * (1 + direction.y)) / 2 + (direction.x ? offset : 0),
  };
}

function arrowHead(point: MapPoint, before: MapPoint): string {
  const length = Math.hypot(before.x - point.x, before.y - point.y) || 1;
  const direction = { x: (before.x - point.x) / length, y: (before.y - point.y) / length };
  const base = { x: point.x + direction.x * 9, y: point.y + direction.y * 9 };
  return `M${point.x},${point.y}L${base.x + direction.y * 5},${base.y - direction.x * 5}L${base.x - direction.y * 5},${base.y + direction.x * 5}Z`;
}

export function labelBounds(label: string, center: MapPoint): MapBounds {
  const width = Math.min(mapLabelWidth, label.length * 6.4 + 18);
  return {
    left: center.x - width / 2,
    right: center.x + width / 2,
    top: center.y - mapLabelHeight / 2,
    bottom: center.y + mapLabelHeight / 2,
  };
}

export function titleBounds(title: string, frame: MapBounds): MapBounds {
  return {
    left: frame.left + mapContainerInset - 8,
    right: Math.min(frame.right - 8, frame.left + mapContainerInset + title.length * 7.5 + 8),
    top: frame.top + 8,
    bottom: frame.top + mapContainerHeader - 8,
  };
}

export interface MapObstacle {
  nodeId: string;
  title: boolean;
  bounds: MapBounds;
}

export function connectionObstacles(
  nodes: readonly MapPlace[],
  frames: MapFrames,
  from: string,
  to: string,
): MapObstacle[] {
  const places = new Map(nodes.map((node) => [node.id, node]));
  const containers = containerIds(nodes);
  return nodes.flatMap((node): MapObstacle[] => {
    const frame = frames.get(node.id)!;
    if (node.id === from || node.id === to) return [{ nodeId: node.id, title: false, bounds: frame }];
    if (!containers.has(node.id)) return [{ nodeId: node.id, title: false, bounds: frame }];
    if (holds(places, node.id, from) || holds(places, node.id, to))
      return [{ nodeId: node.id, title: true, bounds: titleBounds(node.title ?? "", frame) }];
    return [{ nodeId: node.id, title: false, bounds: frame }];
  });
}

function onEdge(point: MapPoint, frame: MapBounds): boolean {
  const across = point.x >= frame.left - 1 && point.x <= frame.right + 1;
  const down = point.y >= frame.top - 1 && point.y <= frame.bottom + 1;
  return (
    (across && (Math.abs(point.y - frame.top) <= 1 || Math.abs(point.y - frame.bottom) <= 1)) ||
    (down && (Math.abs(point.x - frame.left) <= 1 || Math.abs(point.x - frame.right) <= 1))
  );
}

function savedRoute(
  route: MapRoute | null,
  from: MapBounds,
  to: MapBounds,
  obstacles: readonly MapObstacle[],
): { points: MapPoint[]; label: MapPoint | null } | null {
  if (!route) return null;
  const place = (point: MapPoint) => ({ x: from.left + point.x, y: from.top + point.y });
  const points = corners(route.points.map(place));
  if (!onEdge(points[0], from) || !onEdge(points.at(-1)!, to)) return null;
  if (obstacles.some((obstacle) => blocked(points, obstacle.bounds))) return null;
  return { points, label: route.label && place(route.label) };
}

function elbow(start: MapPoint, startSide: Side, end: MapPoint, lane: number): MapPoint[] {
  if (directions[startSide].x) {
    if (Math.abs(start.y - end.y) < 1) return [start, { x: end.x, y: start.y }];
    const middle = (start.x + end.x) / 2 + lane;
    return [start, { x: middle, y: start.y }, { x: middle, y: end.y }, end];
  }
  if (Math.abs(start.x - end.x) < 1) return [start, { x: start.x, y: end.y }];
  const middle = (start.y + end.y) / 2 + lane;
  return [start, { x: start.x, y: middle }, { x: end.x, y: middle }, end];
}

function detour(
  start: MapPoint,
  startSide: Side,
  end: MapPoint,
  endSide: Side,
  boxes: readonly MapBounds[],
  clearance: number,
): MapPoint[] | null {
  const stub = (point: MapPoint, side: Side) => ({
    x: point.x + directions[side].x * clearance,
    y: point.y + directions[side].y * clearance,
  });
  return routeAround(
    start,
    stub(start, startSide),
    end,
    stub(end, endSide),
    boxes,
    clearance,
  );
}

function labelPoint(
  label: string,
  points: readonly MapPoint[],
  avoid: readonly MapBounds[],
): MapPoint {
  const segments = points
    .slice(1)
    .map((end, index) => ({
      start: points[index],
      end,
      length: Math.hypot(end.x - points[index].x, end.y - points[index].y),
    }))
    .sort((first, second) => second.length - first.length);
  const candidates = segments.flatMap(({ start, end }) =>
    [0.5, 0.35, 0.65, 0.2, 0.8].map((share) => ({
      x: start.x + (end.x - start.x) * share,
      y: start.y + (end.y - start.y) * share,
    })),
  );
  return (
    candidates.find((candidate) => {
      const bounds = labelBounds(label, candidate);
      return !avoid.some((box) => boundsOverlap(box, bounds));
    }) ?? candidates[0]
  );
}

export function mapEdges(
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
  frames: MapFrames = mapFrames(nodes),
  avoidCards = true,
): MapEdge[] {
  const places = new Map(nodes.map((node) => [node.id, node]));
  const visible = connections.filter(
    ({ from, to }) =>
      places.has(from) && places.has(to) && !holds(places, from, to) && !holds(places, to, from),
  );
  const routes = new Map<string, { points: MapPoint[]; label: MapPoint | null }>();
  const obstacles = new Map<string, MapObstacle[]>();
  for (const connection of visible) {
    const { id, from, to, route } = connection;
    if (!avoidCards) continue;
    const blocking = connectionObstacles(nodes, frames, from, to);
    obstacles.set(id, blocking);
    const saved = savedRoute(route, frames.get(from)!, frames.get(to)!, blocking);
    if (saved) routes.set(id, saved);
  }
  const live = visible.filter((connection) => !routes.has(connection.id));
  const sides = new Map(
    live.map(({ id, from, to }) => [id, facingSides(frames.get(from)!, frames.get(to)!)]),
  );
  const ports = new Map<string, { id: string; end: 0 | 1; other: MapBounds }[]>();
  for (const { id, from, to } of live)
    for (const end of [0, 1] as const) {
      const nodeId = end ? to : from;
      const key = `${nodeId}:${sides.get(id)![end]}`;
      ports.set(key, [
        ...(ports.get(key) ?? []),
        { id, end, other: frames.get(end ? from : to)! },
      ]);
    }
  const offsets = new Map<string, number>();
  for (const [key, list] of ports) {
    const [nodeId, side] = key.split(":") as [string, Side];
    const frame = frames.get(nodeId)!;
    const across = directions[side].y !== 0;
    const length = across ? frame.right - frame.left : frame.bottom - frame.top;
    const gap = Math.min(portGap, (length - 24) / list.length);
    const center = (box: MapBounds) =>
      across ? (box.left + box.right) / 2 : (box.top + box.bottom) / 2;
    list.sort(
      (first, second) =>
        center(first.other) - center(second.other) || first.id.localeCompare(second.id),
    );
    list.forEach(({ id, end }, index) =>
      offsets.set(`${id}:${end}`, (index - (list.length - 1) / 2) * gap),
    );
  }
  const separate = avoidCards && connections.length <= carefulConnections;
  const placed = [...routes.values()].map((route) => route.points);
  const onSharedTrack = (points: readonly MapPoint[]) =>
    separate && placed.some((other) => encounter(points, other).shared > sharedTrack);
  const settle = (id: string, route: MapPoint[]) => {
    const points = corners(route);
    routes.set(id, { points, label: null });
    placed.push(points);
  };
  for (const [order, { id, from, to }] of live.entries()) {
    const [startSide, endSide] = sides.get(id)!;
    const start = sidePoint(frames.get(from)!, startSide, offsets.get(`${id}:0`));
    const end = sidePoint(frames.get(to)!, endSide, offsets.get(`${id}:1`));
    const boxes = (obstacles.get(id) ?? []).map((obstacle) => obstacle.bounds);
    const lanes = separate
      ? laneOffsets
      : [avoidCards ? laneOffsets[order % 5] : 0];
    const open = lanes
      .map((lane) => elbow(start, startSide, end, lane))
      .filter((points) => !boxes.some((box) => blocked(points, box)));
    const direct = open.find((points) => !onSharedTrack(points));
    if (direct) {
      settle(id, direct);
      continue;
    }
    const choices = separate ? clearances : [routeClearance - (order % 3) * 3];
    let separated: MapPoint[] | null = null;
    let clear: MapPoint[] | null = open[0] ?? null;
    for (const clearance of [...choices, ...tightClearances]) {
      if (clear && tightClearances.includes(clearance)) break;
      const route = detour(start, startSide, end, endSide, boxes, clearance);
      if (!route) continue;
      clear ??= route;
      if (onSharedTrack(route)) continue;
      separated = route;
      break;
    }
    settle(id, separated ?? clear ?? elbow(start, startSide, end, 0));
  }
  const containers = containerIds(nodes);
  const cards = avoidCards
    ? nodes.map((node) => {
        const frame = frames.get(node.id)!;
        return containers.has(node.id) ? titleBounds(node.title ?? "", frame) : frame;
      })
    : [];
  const labels: MapBounds[] = [];
  for (const { id, label } of visible) {
    const saved = routes.get(id)!.label;
    if (saved && label) labels.push(labelBounds(label, saved));
  }
  return visible.map((connection) => {
    const { points, label: saved } = routes.get(connection.id)!;
    const label = saved ?? labelPoint(connection.label, points, [...cards, ...labels]);
    if (!saved && connection.label) labels.push(labelBounds(connection.label, label));
    return {
      connection,
      points,
      path: roundedPath(points),
      label,
      arrows: [
        ...(connection.arrow === "none" ? [] : [arrowHead(points.at(-1)!, points.at(-2)!)]),
        ...(connection.arrow === "both" ? [arrowHead(points[0], points[1])] : []),
      ],
    };
  });
}
