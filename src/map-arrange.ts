import type { ELK, ElkExtendedEdge, ElkNode, LayoutOptions } from "elkjs/lib/elk-api";
import { inspectLayout, problemCost } from "./map-inspect";
import {
  boundsOverlap,
  containerIds,
  labelBounds,
  makeRoom,
  mapColumnGap,
  mapContainerHeader,
  mapContainerInset,
  mapEdges,
  mapFrames,
  mapNodeHeight,
  mapNodeWidth,
  mapRowGap,
  nodeBounds,
} from "./map-layout";
import type { MapBounds, MapPlace, MapPoint } from "./map-layout";
import { holds, withContents } from "./maps";
import type { MapConnection, MapOperation, MapRoute } from "./maps";

const searchTime = 1500;
const patience = 36;
const largeGroup = 120;
const componentGap = mapRowGap * 2;
const defaultShape = { width: 1180, height: 820 };

export interface MapShape {
  width: number;
  height: number;
}

export interface ArrangeOptions {
  selectedIds?: ReadonlySet<string> | null;
  shape?: MapShape;
  direction?: "auto" | "right" | "down";
}

interface Arrangement {
  nodes: MapPlace[];
  connections: MapConnection[];
}

interface Candidate {
  direction: "RIGHT" | "DOWN";
  layering: string;
  placement: string;
  seed: number;
}

let engine: Promise<ELK> | undefined;

async function createEngine(): Promise<ELK> {
  if (import.meta.env.MODE === "test") {
    const { default: Engine } = await import("elkjs/lib/elk.bundled.js");
    return new Engine();
  }
  const { default: Engine } = await import("elkjs/lib/elk-api.js");
  return new Engine({
    workerFactory: () =>
      new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url)),
  });
}

function layoutEngine(): Promise<ELK> {
  engine ??= createEngine().catch((error) => {
    engine = undefined;
    throw error;
  });
  return engine;
}

function candidates(direction: ArrangeOptions["direction"], size: number): Candidate[] {
  const directions =
    direction === "right"
      ? (["RIGHT"] as const)
      : direction === "down"
        ? (["DOWN"] as const)
        : (["RIGHT", "DOWN"] as const);
  const list: Candidate[] = [];
  for (let seed = 1; seed <= (size < 5 ? 1 : 16); seed += 1)
    for (const placement of ["NETWORK_SIMPLEX", "BRANDES_KOEPF"])
      for (const layering of ["NETWORK_SIMPLEX", "COFFMAN_GRAHAM", "LONGEST_PATH_SOURCE"])
        for (const each of directions) list.push({ direction: each, layering, placement, seed });
  return list;
}

function graph(
  arrangement: Arrangement,
  candidate: Candidate,
  shape: MapShape,
): ElkNode {
  const { nodes, connections } = arrangement;
  const contents = new Map<string | null, MapPlace[]>();
  for (const node of nodes)
    contents.set(node.parentId, [...(contents.get(node.parentId) ?? []), node]);
  const nested = contents.size > 1;
  const build = (node: MapPlace): ElkNode => {
    const children = contents.get(node.id);
    return children
      ? {
          id: node.id,
          children: children.map(build),
          layoutOptions: {
            "elk.padding": `[top=${mapContainerHeader},left=${mapContainerInset},bottom=${mapContainerInset},right=${mapContainerInset}]`,
          },
        }
      : { id: node.id, width: mapNodeWidth, height: mapNodeHeight };
  };
  const across = candidate.direction === "DOWN";
  const perLayer = across
    ? Math.round(shape.width / (mapNodeWidth + mapRowGap))
    : Math.round(shape.height / (mapNodeHeight + mapRowGap));
  const options: LayoutOptions = {
    "elk.algorithm": "layered",
    "elk.direction": candidate.direction,
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.randomSeed": String(candidate.seed),
    "elk.json.edgeCoords": "ROOT",
    "elk.json.shapeCoords": "ROOT",
    "elk.spacing.nodeNode": "28",
    "elk.spacing.edgeNode": "14",
    "elk.spacing.edgeEdge": "12",
    "elk.spacing.edgeLabel": "4",
    "elk.layered.spacing.nodeNodeBetweenLayers": "36",
    "elk.layered.spacing.edgeNodeBetweenLayers": "14",
    "elk.layered.spacing.edgeEdgeBetweenLayers": "12",
    "elk.layered.thoroughness": nodes.length > largeGroup ? "2" : "20",
    "elk.layered.layering.strategy": candidate.layering,
    "elk.layered.layering.coffmanGraham.layerBound": String(Math.max(3, perLayer + 1)),
    "elk.layered.nodePlacement.strategy": candidate.placement,
    ...(nested ? { "elk.hierarchyHandling": "INCLUDE_CHILDREN" } : {}),
  };
  return {
    id: "map",
    layoutOptions: options,
    children: (contents.get(null) ?? []).map(build),
    edges: connections.map(({ id, from, to, label }): ElkExtendedEdge => {
      const size = labelBounds(label, { x: 0, y: 0 });
      return {
        id,
        sources: [from],
        targets: [to],
        labels: label
          ? [
              {
                text: label,
                width: size.right - size.left + 6,
                height: size.bottom - size.top + 4,
                layoutOptions: { "elk.edgeLabels.inline": "true" },
              },
            ]
          : [],
      };
    }),
  };
}

function meetFrame(points: MapPoint[], end: "start" | "finish", frame: MapBounds): boolean {
  const index = end === "start" ? 0 : points.length - 1;
  const point = points[index];
  const next = points[end === "start" ? 1 : points.length - 2];
  const nearest = (value: number, low: number, high: number) =>
    Math.abs(value - low) <= Math.abs(value - high) ? low : high;
  if (Math.abs(point.y - next.y) < 0.5) {
    point.x = nearest(point.x, frame.left, frame.right);
    return point.y > frame.top && point.y < frame.bottom;
  }
  point.y = nearest(point.y, frame.top, frame.bottom);
  return point.x > frame.left && point.x < frame.right;
}

function readLayout(arrangement: Arrangement, layout: ElkNode): Arrangement {
  const positions = new Map<string, MapPoint>();
  const visit = (node: ElkNode): void => {
    positions.set(node.id, { x: Math.round(node.x ?? 0), y: Math.round(node.y ?? 0) });
    node.children?.forEach(visit);
  };
  visit(layout);
  const nodes = arrangement.nodes.map((node) => ({ ...node, ...positions.get(node.id)! }));
  const frames = mapFrames(nodes);
  const edges = new Map((layout.edges ?? []).map((edge) => [edge.id, edge]));
  const connections = arrangement.connections.map((connection) => {
    const edge = edges.get(connection.id) as ElkExtendedEdge | undefined;
    const section = edge?.sections?.[0];
    if (!section) return { ...connection, route: null };
    const from = frames.get(connection.from)!;
    const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map(
      ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }),
    );
    const fits =
      meetFrame(points, "start", from) &&
      meetFrame(points, "finish", frames.get(connection.to)!);
    const label = edge?.labels?.[0];
    const place = ({ x, y }: MapPoint) => ({
      x: Math.round(x - from.left),
      y: Math.round(y - from.top),
    });
    const route: MapRoute | null =
      fits && points.length <= 64
        ? {
            points: points.map(place),
            label: label
              ? place({
                  x: label.x! + label.width! / 2,
                  y: label.y! + label.height! / 2,
                })
              : null,
          }
        : null;
    return { ...connection, route };
  });
  return { nodes, connections };
}

function fittingZoom(bounds: MapBounds, shape: MapShape): number {
  return Math.min(
    1,
    shape.width / (bounds.right - bounds.left),
    shape.height / (bounds.bottom - bounds.top),
  );
}

function score({ nodes, connections }: Arrangement, shape: MapShape): number {
  const frames = mapFrames(nodes);
  const edges = mapEdges(nodes, connections, frames);
  const bends = edges.reduce((total, edge) => total + edge.points.length - 2, 0);
  return (
    problemCost(inspectLayout(nodes, connections, frames, edges)) +
    12 / fittingZoom(nodeBounds(nodes)!, shape) +
    bends * 0.2
  );
}

async function arrangeGroup(
  arrangement: Arrangement,
  shape: MapShape,
  direction: ArrangeOptions["direction"],
  deadline: number,
): Promise<Arrangement> {
  const elk = await layoutEngine();
  let best: { arrangement: Arrangement; score: number } | null = null;
  let failure: unknown;
  let unimproved = 0;
  for (const candidate of candidates(direction, arrangement.nodes.length)) {
    if (best && (performance.now() > deadline || unimproved >= patience)) break;
    unimproved += 1;
    try {
      const layout = await elk.layout(graph(arrangement, candidate, shape));
      const arranged = readLayout(arrangement, layout);
      const result = score(arranged, shape);
      if (best && result >= best.score) continue;
      best = { arrangement: arranged, score: result };
      unimproved = 0;
    } catch (error) {
      failure = error;
    }
  }
  if (!best) throw failure instanceof Error ? failure : Error("The map could not be arranged.");
  return best.arrangement;
}

function groups({ nodes, connections }: Arrangement): Arrangement[] {
  const neighbours = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  const join = (first: string, second: string) => {
    neighbours.get(first)!.push(second);
    neighbours.get(second)!.push(first);
  };
  for (const { from, to } of connections) join(from, to);
  for (const node of nodes) if (node.parentId) join(node.id, node.parentId);
  const visited = new Set<string>();
  return nodes.flatMap((node) => {
    if (visited.has(node.id)) return [];
    const group = new Set([node.id]);
    for (const identity of group)
      for (const neighbour of neighbours.get(identity)!) group.add(neighbour);
    for (const identity of group) visited.add(identity);
    return [
      {
        nodes: nodes.filter((candidate) => group.has(candidate.id)),
        connections: connections.filter((connection) => group.has(connection.from)),
      },
    ];
  });
}

function pack(parts: readonly Arrangement[], shape: MapShape): Arrangement {
  const boxes = parts
    .map((part) => {
      const bounds = nodeBounds(part.nodes)!;
      const reach = mapEdges(part.nodes, part.connections).flatMap((edge) => edge.points);
      return {
        part,
        left: Math.min(bounds.left, ...reach.map((point) => point.x)),
        top: Math.min(bounds.top, ...reach.map((point) => point.y)),
        right: Math.max(bounds.right, ...reach.map((point) => point.x)),
        bottom: Math.max(bounds.bottom, ...reach.map((point) => point.y)),
      };
    })
    .sort(
      (first, second) =>
        Number(first.part.nodes.length === 1) - Number(second.part.nodes.length === 1) ||
        second.bottom - second.top - (first.bottom - first.top),
    );
  const widest = Math.max(...boxes.map((box) => box.right - box.left));
  const area = boxes.reduce(
    (total, box) =>
      total + (box.right - box.left + componentGap) * (box.bottom - box.top + componentGap),
    0,
  );
  const widths = [1, 1.25, 1.5, 2].map((share) =>
    Math.max(widest, Math.sqrt(area * (shape.width / shape.height)) * share),
  );
  const layouts = [widest, ...widths].map((limit) => {
    let x = 0;
    let y = 0;
    let row = 0;
    let width = 0;
    const offsets = boxes.map((box, index) => {
      const single = box.part.nodes.length === 1 && boxes[index - 1]?.part.nodes.length === 1;
      const gap = single ? mapRowGap : componentGap;
      const size = { width: box.right - box.left, height: box.bottom - box.top };
      if (x && x + gap + size.width > limit) {
        x = 0;
        y += row + gap;
        row = 0;
      } else if (x) x += gap;
      const offset = { x: x - box.left, y: y - box.top };
      x += size.width;
      width = Math.max(width, x);
      row = Math.max(row, size.height);
      return offset;
    });
    return { offsets, zoom: Math.min(shape.width / width, shape.height / (y + row)) };
  });
  const { offsets } = layouts.sort((first, second) => second.zoom - first.zoom)[0];
  return {
    nodes: boxes.flatMap(({ part }, index) =>
      part.nodes.map((node) => ({
        ...node,
        x: node.x + offsets[index].x,
        y: node.y + offsets[index].y,
      })),
    ),
    connections: boxes.flatMap(({ part }) => part.connections),
  };
}

async function arrangeTogether(
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
  area: MapShape,
  direction: NonNullable<ArrangeOptions["direction"]>,
  deadline: number,
): Promise<Arrangement> {
  const parts = groups({ nodes: [...nodes], connections: [...connections] });
  const connected = parts.filter((part) => part.nodes.length > 1);
  const results: Arrangement[] = [];
  for (const [index, part] of connected.entries()) {
    const remaining = Math.max(0, deadline - performance.now());
    const weight =
      part.nodes.length /
      connected.slice(index).reduce((total, other) => total + other.nodes.length, 0);
    results.push(
      await arrangeGroup(part, area, direction, performance.now() + remaining * weight),
    );
  }
  const packed = pack([...results, ...parts.filter((part) => part.nodes.length === 1)], area);
  const containers = containerIds(packed.nodes);
  const frames = mapFrames(packed.nodes);
  return {
    nodes: packed.nodes.map((node) => {
      const frame = frames.get(node.id)!;
      return containers.has(node.id) ? { ...node, x: frame.left, y: frame.top } : node;
    }),
    connections: packed.connections,
  };
}

export async function arrangeMap(
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
  { selectedIds = null, shape = defaultShape, direction = "auto" }: ArrangeOptions = {},
): Promise<MapOperation[]> {
  const places = new Map(nodes.map((node) => [node.id, node]));
  const chosen = selectedIds ?? new Set(places.keys());
  const top = nodes.filter(
    (node) =>
      chosen.has(node.id) && ![...chosen].some((identity) => holds(places, identity, node.id)),
  );
  const area = {
    width: Math.max(320, shape.width || defaultShape.width),
    height: Math.max(320, shape.height || defaultShape.height),
  };
  const deadline = performance.now() + searchTime;
  const parentOf = ({ parentId }: MapPlace) =>
    parentId && places.has(parentId) ? parentId : null;
  const parents = [...new Set(top.map(parentOf))];
  const routes: MapOperation[] = [];
  let current = [...nodes];
  for (const [index, parentId] of parents.entries()) {
    const roots = new Set(
      top.filter((node) => parentOf(node) === parentId).map((node) => node.id),
    );
    const included = withContents(nodes, roots);
    const moving = current
      .filter((node) => included.has(node.id))
      .map((node) => (roots.has(node.id) ? { ...node, parentId: null } : node));
    const origin = nodeBounds(moving)!;
    const arranged = await arrangeTogether(
      moving,
      connections.filter(
        ({ from, to }) =>
          included.has(from) &&
          included.has(to) &&
          !holds(places, from, to) &&
          !holds(places, to, from),
      ),
      area,
      direction,
      performance.now() + Math.max(0, deadline - performance.now()) / (parents.length - index),
    );
    const extent = nodeBounds(arranged.nodes)!;
    const offset = { x: origin.left - extent.left, y: origin.top - extent.top };
    const target = {
      left: origin.left,
      top: origin.top,
      right: extent.right + offset.x,
      bottom: extent.bottom + offset.y,
    };
    const frames = mapFrames(current);
    const fixed = current
      .filter((node) => parentOf(node) === parentId && !roots.has(node.id))
      .map((node) => frames.get(node.id)!);
    if (fixed.some((frame) => boundsOverlap(frame, target, mapRowGap)))
      offset.x += Math.max(...fixed.map((frame) => frame.right)) + mapColumnGap - origin.left;
    const placed = new Map(arranged.nodes.map((node) => [node.id, node]));
    current = current.map((node) => {
      const point = placed.get(node.id);
      return point
        ? { ...node, x: Math.round(point.x + offset.x), y: Math.round(point.y + offset.y) }
        : node;
    });
    if (parentId) current = makeRoom(current, parentId);
    routes.push(
      ...arranged.connections.map(
        ({ id, route }): MapOperation => ({ kind: "set-route", connectionId: id, route }),
      ),
    );
  }
  return [
    ...current.flatMap((node): MapOperation[] => {
      const before = places.get(node.id)!;
      return node.x === before.x && node.y === before.y
        ? []
        : [{ kind: "move-node", nodeId: node.id, x: node.x, y: node.y }];
    }),
    ...routes,
  ];
}
