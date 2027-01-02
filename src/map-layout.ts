import type { MapConnection, MapNode } from "./maps";

export const mapNodeWidth = 220;
export const mapNodeHeight = 92;
export const mapColumnGap = 100;
export const mapRowGap = 36;

export interface MapPoint {
  x: number;
  y: number;
}

export interface MapBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MapEdge {
  connection: MapConnection;
  path: string;
  label: MapPoint;
  arrows: string[];
}

export function nodeBounds(nodes: readonly MapPoint[]): MapBounds | null {
  if (!nodes.length) return null;
  return {
    left: Math.min(...nodes.map((node) => node.x)),
    top: Math.min(...nodes.map((node) => node.y)),
    right: Math.max(...nodes.map((node) => node.x)) + mapNodeWidth,
    bottom: Math.max(...nodes.map((node) => node.y)) + mapNodeHeight,
  };
}

function occupied(nodes: readonly MapPoint[], point: MapPoint): boolean {
  return nodes.some(
    (node) =>
      Math.abs(node.x - point.x) < mapNodeWidth + mapRowGap &&
      Math.abs(node.y - point.y) < mapNodeHeight + mapRowGap,
  );
}

export function gridPlacement(
  nodes: readonly MapPoint[],
  count: number,
  center: MapPoint,
): MapPoint[] {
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
      if (!moved.some((point) => occupied(nodes, point))) return moved;
    }
  }
  return openPlacement(nodes, count);
}

export function openPlacement(nodes: readonly MapPoint[], count: number): MapPoint[] {
  const bounds = nodeBounds(nodes);
  const left = bounds ? bounds.right + mapColumnGap : 0;
  const top = bounds?.top ?? 0;
  return Array.from({ length: count }, (_, index) => ({
    x: left + Math.floor(index / 6) * (mapNodeWidth + mapRowGap),
    y: top + (index % 6) * (mapNodeHeight + mapRowGap),
  }));
}

export function nearbyPlacement(
  nodes: readonly MapPoint[],
  neighbours: readonly MapPoint[],
): MapPoint {
  if (!neighbours.length) return openPlacement(nodes, 1)[0];
  const origin = neighbours[0];
  for (let column = 1; column <= 4; column += 1)
    for (let row = 0; row < 12; row += 1) {
      const point = {
        x: origin.x + column * (mapNodeWidth + mapColumnGap),
        y:
          origin.y +
          (row % 2 ? -1 : 1) * Math.ceil(row / 2) * (mapNodeHeight + mapRowGap),
      };
      if (!occupied(nodes, point)) return point;
    }
  return openPlacement(nodes, 1)[0];
}

interface LayoutNode extends MapPoint {
  id: string;
}

function layeredColumns(
  nodes: readonly LayoutNode[],
  connections: readonly MapConnection[],
): string[][] {
  const position = new Map(nodes.map((node, index) => [node.id, index]));
  const outgoing = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  const incoming = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  const neighbours = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  for (const connection of connections) {
    outgoing.get(connection.from)!.push(connection.to);
    incoming.set(connection.to, incoming.get(connection.to)! + 1);
    neighbours.get(connection.from)!.push(connection.to);
    neighbours.get(connection.to)!.push(connection.from);
  }
  const layer = new Map<string, number>();
  const ordered = [...nodes].sort(
    (first, second) =>
      incoming.get(first.id)! - incoming.get(second.id)! ||
      position.get(first.id)! - position.get(second.id)!,
  );
  for (const root of ordered) {
    if (layer.has(root.id)) continue;
    layer.set(root.id, 0);
    const queue = [root.id];
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index];
      for (const neighbour of neighbours.get(current)!) {
        if (layer.has(neighbour)) continue;
        const forward = outgoing.get(current)!.includes(neighbour);
        layer.set(neighbour, layer.get(current)! + (forward ? 1 : -1));
        queue.push(neighbour);
      }
    }
    const smallest = Math.min(...queue.map((identity) => layer.get(identity)!));
    for (const identity of queue)
      layer.set(identity, layer.get(identity)! - smallest);
  }
  const columns: string[][] = [];
  for (const node of nodes) (columns[layer.get(node.id)!] ??= []).push(node.id);
  for (let pass = 0; pass < 4; pass += 1)
    for (const [index, column] of columns.entries()) {
      const adjacent = columns[pass % 2 ? index + 1 : index - 1];
      if (!adjacent) continue;
      const rank = new Map(adjacent.map((identity, row) => [identity, row]));
      const weight = new Map(
        column.map((identity, row) => {
          const ranks = neighbours
            .get(identity)!
            .flatMap((neighbour) => rank.get(neighbour) ?? []);
          return [
            identity,
            ranks.length
              ? ranks.reduce((total, value) => total + value, 0) / ranks.length
              : row,
          ];
        }),
      );
      column.sort((first, second) => weight.get(first)! - weight.get(second)!);
    }
  return columns;
}

export function tidyPositions(
  nodes: readonly MapNode[],
  connections: readonly MapConnection[],
  selectedIds: ReadonlySet<string> | null = null,
): Map<string, MapPoint> {
  const arranged = selectedIds
    ? nodes.filter((node) => selectedIds.has(node.id))
    : nodes;
  const included = new Set(arranged.map((node) => node.id));
  const links = connections.filter(
    (connection) => included.has(connection.from) && included.has(connection.to),
  );
  const connected = new Set(
    links.flatMap((connection) => [connection.from, connection.to]),
  );
  const fixed = nodes.filter((node) => !included.has(node.id));
  const origin = nodeBounds(arranged);
  const points = new Map<string, MapPoint>();
  if (!origin) return points;
  const adjacency = new Map<string, Set<string>>();
  for (const link of links) {
    for (const [first, second] of [[link.from, link.to], [link.to, link.from]])
      adjacency.set(first, (adjacency.get(first) ?? new Set()).add(second));
  }
  const visited = new Set<string>();
  let top = 0;
  for (const node of arranged) {
    if (!connected.has(node.id) || visited.has(node.id)) continue;
    const group = new Set([node.id]);
    for (const identity of group)
      for (const neighbour of adjacency.get(identity) ?? []) group.add(neighbour);
    for (const identity of group) visited.add(identity);
    const columns = layeredColumns(
      arranged.filter((candidate) => group.has(candidate.id)),
      links.filter((link) => group.has(link.from)),
    );
    const rowsPerColumn = 10;
    const wrapped = columns.flatMap((column) =>
      Array.from({ length: Math.ceil(column.length / rowsPerColumn) }, (_, index) =>
        column.slice(index * rowsPerColumn, (index + 1) * rowsPerColumn),
      ),
    );
    const rows = Math.max(...wrapped.map((column) => column.length));
    const height = rows * (mapNodeHeight + mapRowGap) - mapRowGap;
    wrapped.forEach((column, index) => {
      const columnHeight = column.length * (mapNodeHeight + mapRowGap) - mapRowGap;
      column.forEach((identity, row) =>
        points.set(identity, {
          x: index * (mapNodeWidth + mapColumnGap),
          y: top + (height - columnHeight) / 2 + row * (mapNodeHeight + mapRowGap),
        }),
      );
    });
    top += height + mapRowGap * 2;
  }
  const loose = arranged.filter((node) => !connected.has(node.id));
  const columns = Math.max(3, Math.ceil(Math.sqrt(loose.length)));
  loose.forEach((node, index) =>
    points.set(node.id, {
      x: (index % columns) * (mapNodeWidth + mapRowGap),
      y: top + Math.floor(index / columns) * (mapNodeHeight + mapRowGap),
    }),
  );
  let shift = 0;
  const placed = () =>
    [...points.values()].map((point) => ({
      x: origin.left + point.x + shift,
      y: origin.top + point.y,
    }));
  if (fixed.length && placed().some((point) => occupied(fixed, point))) {
    shift = nodeBounds(fixed)!.right + mapColumnGap - origin.left;
  }
  for (const [identity, point] of points)
    points.set(identity, {
      x: Math.round(origin.left + point.x + shift),
      y: Math.round(origin.top + point.y),
    });
  return points;
}

type Side = "left" | "right" | "top" | "bottom";

function facingSides(from: MapPoint, to: MapPoint): [Side, Side] {
  const horizontal = to.x - from.x;
  const vertical = to.y - from.y;
  if (Math.abs(horizontal) / mapNodeWidth >= Math.abs(vertical) / (mapNodeHeight * 1.5))
    return horizontal >= 0 ? ["right", "left"] : ["left", "right"];
  return vertical >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

const directions: Record<Side, MapPoint> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

export function sidePoint(node: MapPoint, side: Side, offset = 0): MapPoint {
  const direction = directions[side];
  return {
    x: node.x + (mapNodeWidth * (1 + direction.x)) / 2 + (direction.y ? offset : 0),
    y: node.y + (mapNodeHeight * (1 + direction.y)) / 2 + (direction.x ? offset : 0),
  };
}

function arrowHead(point: MapPoint, side: Side): string {
  const direction = directions[side];
  const base = { x: point.x + direction.x * 9, y: point.y + direction.y * 9 };
  return `M${point.x},${point.y}L${base.x + direction.y * 5},${base.y + direction.x * 5}L${base.x - direction.y * 5},${base.y - direction.x * 5}Z`;
}

export function mapEdges(
  positions: ReadonlyMap<string, MapPoint>,
  connections: readonly MapConnection[],
): MapEdge[] {
  const pairs = new Map<string, MapConnection[]>();
  for (const connection of connections) {
    const key = [connection.from, connection.to].sort().join(":");
    pairs.set(key, [...(pairs.get(key) ?? []), connection]);
  }
  return connections.flatMap((connection) => {
    const from = positions.get(connection.from);
    const to = positions.get(connection.to);
    if (!from || !to) return [];
    const siblings = pairs.get([connection.from, connection.to].sort().join(":"))!;
    const [fromSide, toSide] = facingSides(from, to);
    const room = directions[fromSide].x ? 22 : 56;
    const spread = Math.min(room, (room * 3) / siblings.length);
    const offset = (siblings.indexOf(connection) - (siblings.length - 1) / 2) * spread;
    const start = sidePoint(from, fromSide, offset);
    const end = sidePoint(to, toSide, offset);
    const startDirection = directions[fromSide];
    const endDirection = directions[toSide];
    const reach = Math.min(
      120,
      Math.max(24, Math.hypot(end.x - start.x, end.y - start.y) * 0.4),
    );
    const first = {
      x: start.x + startDirection.x * reach,
      y: start.y + startDirection.y * reach,
    };
    const second = {
      x: end.x + endDirection.x * reach,
      y: end.y + endDirection.y * reach,
    };
    const shift = siblings.length > 1
      ? (siblings.indexOf(connection) - (siblings.length - 1) / 2) * 16
      : 0;
    if (startDirection.x) {
      first.y += shift;
      second.y += shift;
    } else {
      first.x += shift;
      second.x += shift;
    }
    return [
      {
        connection,
        path: `M${start.x},${start.y}C${first.x},${first.y} ${second.x},${second.y} ${end.x},${end.y}`,
        label: {
          x: (start.x + 3 * first.x + 3 * second.x + end.x) / 8,
          y: (start.y + 3 * first.y + 3 * second.y + end.y) / 8,
        },
        arrows: [
          ...(connection.arrow === "none" ? [] : [arrowHead(end, toSide)]),
          ...(connection.arrow === "both" ? [arrowHead(start, fromSide)] : []),
        ],
      },
    ];
  });
}
