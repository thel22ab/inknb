import { z } from "zod";
import { headingKey, holds, mapConnectionSchema, mapNodeSchema } from "./maps";
import type { MapChange, MapConnection, MapContent, MapNode } from "./maps";
import { mapChangeSchema } from "./maps";

const pointStatusSchema = z.enum(["open", "dismissed", "undone"]);

export const mapStepSchema = z.object({
  changes: z.array(mapChangeSchema),
  points: z.array(
    z.object({ id: z.string().uuid(), before: pointStatusSchema, after: pointStatusSchema }),
  ),
});

const recordSchema = z.discriminatedUnion("kind", [
  mapStepSchema.extend({ kind: z.literal("step") }),
  z.object({ kind: z.literal("undo") }),
  z.object({ kind: z.literal("redo") }),
]);

export type MapStep = z.infer<typeof mapStepSchema>;
export type MapRecord = z.infer<typeof recordSchema>;

function samePosition(first: MapNode, second: MapNode): boolean {
  return first.x === second.x && first.y === second.y;
}

function sameParent(first: MapNode, second: MapNode): boolean {
  return first.parentId === second.parentId;
}

function sameRoute(first: MapConnection, second: MapConnection): boolean {
  return JSON.stringify(first.route) === JSON.stringify(second.route);
}

function sameAttachment(first: MapNode, second: MapNode): boolean {
  return headingKey(first) === headingKey(second);
}

function sameEnds(first: MapConnection, second: MapConnection): boolean {
  return first.from === second.from && first.to === second.to;
}

function sameConnection(first: MapConnection, second: MapConnection): boolean {
  return sameEnds(first, second) && first.label === second.label && first.arrow === second.arrow;
}

function entityChanges<Entity extends { id: string }>(
  before: readonly Entity[],
  after: readonly Entity[],
  same: (first: Entity, second: Entity) => boolean,
): { before: Entity | null; after: Entity | null }[] {
  const previous = new Map(before.map((entity) => [entity.id, entity]));
  const next = new Map(after.map((entity) => [entity.id, entity]));
  return [...new Set([...previous.keys(), ...next.keys()])].flatMap((id) => {
    const first = previous.get(id) ?? null;
    const second = next.get(id) ?? null;
    return first && second && same(first, second) ? [] : [{ before: first, after: second }];
  });
}

export function contentChanges(before: MapContent, after: MapContent): MapChange[] {
  const plainNode = (node: MapNode) => mapNodeSchema.parse(node);
  const plainConnection = (connection: MapConnection) => mapConnectionSchema.parse(connection);
  return [
    ...entityChanges(
      before.nodes,
      after.nodes,
      (first, second) =>
        samePosition(first, second) && sameParent(first, second) && sameAttachment(first, second),
    ).map((change) => ({
      kind: "node" as const,
      before: change.before && plainNode(change.before),
      after: change.after && plainNode(change.after),
    })),
    ...entityChanges(
      before.connections,
      after.connections,
      (first, second) => sameConnection(first, second) && sameRoute(first, second),
    ).map((change) => ({
      kind: "connection" as const,
      before: change.before && plainConnection(change.before),
      after: change.after && plainConnection(change.after),
    })),
    ...(before.title === after.title
      ? []
      : [{ kind: "title" as const, before: before.title, after: after.title }]),
    ...(before.arranged === after.arranged
      ? []
      : [{ kind: "arranged" as const, before: before.arranged, after: after.arranged }]),
  ];
}

export function invertChanges(changes: readonly MapChange[]): MapChange[] {
  return changes.map(
    (change) => ({ ...change, before: change.after, after: change.before }) as MapChange,
  );
}

export function revertChanges(
  content: MapContent,
  changes: readonly MapChange[],
  keepLaterEdits: boolean,
): { content: MapContent; kept: number } {
  const nodes = new Map(content.nodes.map((node) => [node.id, node]));
  const connections = new Map(content.connections.map((connection) => [connection.id, connection]));
  let { title, arranged } = content;
  let kept = 0;
  const editedSince = (differs: boolean) => keepLaterEdits && differs;
  const taken = (node: MapNode) =>
    [...nodes.values()].some((other) => other.id !== node.id && sameAttachment(other, node));
  const connectionChanges = changes.filter((change) => change.kind === "connection");

  for (const { before, after } of connectionChanges) {
    if (before || !after) continue;
    const current = connections.get(after.id);
    if (!current) continue;
    if (editedSince(!sameConnection(current, after))) kept += 1;
    else connections.delete(after.id);
  }
  const laterParents = new Map<string, string | null>();
  for (const change of changes) {
    if (change.kind !== "node" || !change.before || !change.after) continue;
    const { before, after } = change;
    const current = nodes.get(after.id);
    if (!current || sameParent(before, after)) continue;
    if (editedSince(!sameParent(current, after) && !sameParent(current, before))) {
      kept += 1;
      continue;
    }
    laterParents.set(current.id, current.parentId);
    nodes.set(current.id, { ...current, parentId: before.parentId });
  }
  const added = new Map(
    changes.flatMap((change) =>
      change.kind === "node" && !change.before && change.after && nodes.has(change.after.id)
        ? [[change.after.id, change.after] as const]
        : [],
    ),
  );
  const removable = new Set(added.keys());
  for (let size = -1; size !== removable.size; ) {
    size = removable.size;
    for (const id of removable) {
      const current = nodes.get(id)!;
      const after = added.get(id)!;
      const linked =
        [...connections.values()].some(
          (connection) => connection.from === id || connection.to === id,
        ) || [...nodes.values()].some((node) => node.parentId === id && !removable.has(node.id));
      if (
        editedSince(
          linked ||
            !samePosition(current, after) ||
            !sameParent(current, after) ||
            !sameAttachment(current, after),
        )
      )
        removable.delete(id);
    }
  }
  kept += added.size - removable.size;
  for (const id of removable) {
    nodes.delete(id);
    for (const connection of connections.values())
      if (connection.from === id || connection.to === id) connections.delete(connection.id);
  }
  for (const change of changes) {
    if (change.kind !== "node") continue;
    const { before, after } = change;
    if (before && !after) {
      if (nodes.has(before.id)) continue;
      if (taken(before)) kept += 1;
      else nodes.set(before.id, before);
      continue;
    }
    if (!before || !after) continue;
    const current = nodes.get(after.id);
    if (!current) {
      kept += 1;
      continue;
    }
    let next = current;
    if (!samePosition(before, after)) {
      if (editedSince(!samePosition(current, after) && !samePosition(current, before))) kept += 1;
      else next = { ...next, x: before.x, y: before.y };
    }
    if (!sameAttachment(before, after)) {
      const edited = !sameAttachment(current, after) && !sameAttachment(current, before);
      if (editedSince(edited) || taken({ ...before, id: current.id })) kept += 1;
      else
        next = {
          ...next,
          documentId: before.documentId,
          headingId: before.headingId,
          title: before.title,
          level: before.level,
          documentTitle: before.documentTitle,
        };
    }
    nodes.set(next.id, next);
  }
  for (const { before, after } of connectionChanges) {
    if (!before) continue;
    const current = connections.get(before.id);
    if (!after) {
      if (current) continue;
      if (nodes.has(before.from) && nodes.has(before.to)) connections.set(before.id, before);
      else kept += 1;
      continue;
    }
    if (!current) {
      kept += 1;
      continue;
    }
    let next = current;
    let conflicted = false;
    for (const field of ["label", "arrow"] as const) {
      if (before[field] === after[field]) continue;
      if (editedSince(current[field] !== after[field] && current[field] !== before[field]))
        conflicted = true;
      else next = { ...next, [field]: before[field] };
    }
    if (
      !sameRoute(before, after) &&
      !editedSince(!sameRoute(current, after) && !sameRoute(current, before))
    )
      next = { ...next, route: before.route };
    if (!sameEnds(before, after)) {
      if (editedSince(!sameEnds(current, after) && !sameEnds(current, before))) conflicted = true;
      else if (nodes.has(before.from) && nodes.has(before.to))
        next = { ...next, from: before.from, to: before.to };
      else conflicted = true;
    }
    if (conflicted) kept += 1;
    connections.set(next.id, next);
  }
  for (const change of changes) {
    if (change.kind === "title") {
      if (editedSince(title !== change.after && title !== change.before)) kept += 1;
      else title = change.before;
    }
    if (change.kind === "arranged") {
      if (!editedSince(arranged !== change.after)) arranged = change.before;
    }
  }
  for (const [id, parentId] of laterParents) {
    const node = nodes.get(id);
    if (!node?.parentId || (nodes.has(node.parentId) && !holds(nodes, id, id))) continue;
    nodes.set(id, { ...node, parentId });
    kept += 1;
  }
  for (const node of nodes.values())
    if (node.parentId && (!nodes.has(node.parentId) || holds(nodes, node.id, node.id)))
      nodes.set(node.id, { ...node, parentId: null });
  return {
    content: {
      title,
      arranged,
      nodes: [...nodes.values()],
      connections: [...connections.values()].filter(
        (connection) => nodes.has(connection.from) && nodes.has(connection.to),
      ),
    },
    kept,
  };
}

export function replayHistory(text: string): { undo: MapStep[]; redo: MapStep[] } {
  const undo: MapStep[] = [];
  const redo: MapStep[] = [];
  for (const line of text.split("\n")) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = recordSchema.safeParse(value);
    if (!parsed.success) continue;
    const record = parsed.data;
    if (record.kind === "step") {
      undo.push({ changes: record.changes, points: record.points });
      redo.length = 0;
      continue;
    }
    const source = record.kind === "undo" ? undo : redo;
    const step = source.pop();
    if (step) (record.kind === "undo" ? redo : undo).push(step);
  }
  return { undo, redo };
}
