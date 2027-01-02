import {
  boundsOverlap,
  connectionObstacles,
  containerIds,
  labelBounds,
  mapEdges,
  mapFrames,
  titleBounds,
} from "./map-layout";
import type { MapBounds, MapEdge, MapFrames, MapPlace, MapPoint } from "./map-layout";
import { blocked, encounter, sharedTrack } from "./map-routing";
import { holds, nodeTitle } from "./maps";
import type { MapConnection } from "./maps";

const crossingAllowance = 0.1;
const reportedProblems = 20;

export type MapProblemKind =
  | "cards_overlap"
  | "line_behind_card"
  | "line_through_container"
  | "line_over_title"
  | "line_outside_container"
  | "lines_share_track"
  | "label_covered"
  | "connection_hidden"
  | "lines_cross";

export interface MapProblem {
  kind: MapProblemKind;
  message: string;
  nodeIds: string[];
  connectionIds: string[];
}

const costs: Record<MapProblemKind, number> = {
  cards_overlap: 40,
  line_behind_card: 20,
  line_through_container: 14,
  line_over_title: 14,
  line_outside_container: 8,
  lines_share_track: 12,
  label_covered: 10,
  connection_hidden: 0,
  lines_cross: 5,
};

export function problemCost(problems: readonly MapProblem[]): number {
  return problems.reduce((total, problem) => total + costs[problem.kind], 0);
}

function reach(points: readonly MapPoint[]): MapBounds {
  return {
    left: Math.min(...points.map((point) => point.x)),
    right: Math.max(...points.map((point) => point.x)),
    top: Math.min(...points.map((point) => point.y)),
    bottom: Math.max(...points.map((point) => point.y)),
  };
}

function commonContainers(
  places: ReadonlyMap<string, MapPlace>,
  connection: MapConnection,
): MapPlace[] {
  return [...places.values()].filter(
    (place) =>
      holds(places, place.id, connection.from) && holds(places, place.id, connection.to),
  );
}

export function inspectLayout(
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
  frames: MapFrames = mapFrames(nodes),
  edges: readonly MapEdge[] = mapEdges(nodes, connections, frames),
): MapProblem[] {
  const places = new Map(nodes.map((node) => [node.id, node]));
  const containers = containerIds(nodes);
  const name = (identity: string) => nodeTitle({ title: places.get(identity)?.title ?? "" });
  const line = ({ connection }: MapEdge) =>
    `The line from ${name(connection.from)} to ${name(connection.to)}`;
  const labelName = ({ connection }: MapEdge) =>
    `The label “${connection.label}” between ${name(connection.from)} and ${name(connection.to)}`;
  const problems: MapProblem[] = [];
  const report = (
    kind: MapProblemKind,
    message: string,
    nodeIds: string[],
    connectionIds: string[],
  ) => problems.push({ kind, message, nodeIds, connectionIds });

  nodes.forEach((node, index) => {
    for (const other of nodes.slice(index + 1))
      if (
        boundsOverlap(frames.get(node.id)!, frames.get(other.id)!) &&
        !holds(places, node.id, other.id) &&
        !holds(places, other.id, node.id)
      )
        report("cards_overlap", `${name(node.id)} overlaps ${name(other.id)}.`, [node.id, other.id], []);
  });

  const drawn = new Set(edges.map((edge) => edge.connection.id));
  for (const connection of connections)
    if (!drawn.has(connection.id) && places.has(connection.from) && places.has(connection.to))
      report(
        "connection_hidden",
        `The connection between ${name(connection.from)} and ${name(connection.to)} is not drawn, because one holds the other. Remove it if the container already says the same.`,
        [connection.from, connection.to],
        [connection.id],
      );

  const areas = edges.map((edge) => reach(edge.points));
  const labels = edges.map((edge) =>
    edge.connection.label ? labelBounds(edge.connection.label, edge.label) : null,
  );
  edges.forEach((edge, index) => {
    const { id, from, to } = edge.connection;
    for (const obstacle of connectionObstacles(nodes, frames, from, to)) {
      if (!boundsOverlap(obstacle.bounds, areas[index])) continue;
      if (!blocked(edge.points, obstacle.bounds)) continue;
      const target = name(obstacle.nodeId);
      if (obstacle.title)
        report("line_over_title", `${line(edge)} covers the title of ${target}.`, [obstacle.nodeId], [id]);
      else if (containers.has(obstacle.nodeId))
        report("line_through_container", `${line(edge)} passes through ${target}.`, [obstacle.nodeId], [id]);
      else if (
        !nodes.some(
          (node) =>
            holds(places, node.id, obstacle.nodeId) &&
            !holds(places, node.id, from) &&
            !holds(places, node.id, to) &&
            node.id !== from &&
            node.id !== to,
        )
      )
        report("line_behind_card", `${line(edge)} runs behind ${target}.`, [obstacle.nodeId], [id]);
    }
    for (const container of commonContainers(places, edge.connection)) {
      const frame = frames.get(container.id)!;
      const area = areas[index];
      if (
        area.left < frame.left ||
        area.right > frame.right ||
        area.top < frame.top ||
        area.bottom > frame.bottom
      )
        report(
          "line_outside_container",
          `${line(edge)} leaves ${name(container.id)}, although both cards are inside it.`,
          [container.id],
          [id],
        );
    }
    const label = labels[index];
    if (label)
      for (const node of nodes)
        if (containers.has(node.id)) {
          if (boundsOverlap(label, titleBounds(node.title ?? "", frames.get(node.id)!)))
            report(
              "label_covered",
              `${labelName(edge)} covers the title of ${name(node.id)}.`,
              [node.id],
              [id],
            );
        } else if (boundsOverlap(label, frames.get(node.id)!))
          report("label_covered", `${labelName(edge)} overlaps ${name(node.id)}.`, [node.id], [id]);
    edges.forEach((other, position) => {
      if (position === index) return;
      const otherId = other.connection.id;
      if (
        label &&
        boundsOverlap(label, areas[position]) &&
        blocked(other.points, label)
      )
        report(
          "label_covered",
          `${labelName(edge)} sits on ${line(other).replace("The line", "the line")}.`,
          [],
          [id, otherId],
        );
      if (position < index) return;
      const otherLabel = labels[position];
      if (label && otherLabel && boundsOverlap(label, otherLabel))
        report(
          "label_covered",
          `${labelName(edge)} overlaps the label “${other.connection.label}”.`,
          [],
          [id, otherId],
        );
      if (!boundsOverlap(areas[index], areas[position], 1)) return;
      const { crosses, shared } = encounter(edge.points, other.points);
      if (shared > sharedTrack)
        report(
          "lines_share_track",
          `${line(edge)} runs on top of ${line(other).replace("The line", "the line")}.`,
          [],
          [id, otherId],
        );
      else if (crosses)
        report(
          "lines_cross",
          `${line(edge)} crosses ${line(other).replace("The line", "the line")}.`,
          [],
          [id, otherId],
        );
    });
  });
  return problems;
}

export interface MapLayoutReport {
  status: "clear" | "needs_attention";
  summary: string;
  crossings: number;
  problems: MapProblem[];
}

export function layoutReport(
  nodes: readonly MapPlace[],
  connections: readonly MapConnection[],
): MapLayoutReport {
  const found = inspectLayout(nodes, connections);
  const crossings = found.filter((problem) => problem.kind === "lines_cross");
  const problems = found.filter((problem) => problem.kind !== "lines_cross");
  const clear = !problems.length && crossings.length <= connections.length * crossingAllowance;
  const count = (amount: number, singular: string, plural: string) =>
    amount === 1 ? `1 ${singular}` : `${amount} ${plural}`;
  return {
    status: clear ? "clear" : "needs_attention",
    summary: `${count(problems.length, "layout problem", "layout problems")}. ${count(crossings.length, "line crossing", "line crossings")}.`,
    crossings: crossings.length,
    problems: [...problems, ...(clear ? [] : crossings)].slice(0, reportedProblems),
  };
}
