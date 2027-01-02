import { z } from "zod";
import { headingTraceSchema, textFingerprint } from "./heading-history";

const coordinateSchema = z.number().finite().min(-1000000).max(1000000);

export const mapArrowSchema = z.enum(["none", "forward", "both"]);

export const mapNodeSchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  headingId: z.string().min(1),
  title: z.string(),
  level: z.number().int().min(1).max(6),
  documentTitle: z.string(),
  parentId: z.string().uuid().nullable().default(null),
  x: coordinateSchema,
  y: coordinateSchema,
});

const mapPointSchema = z.object({ x: coordinateSchema, y: coordinateSchema });

export const mapRouteSchema = z.object({
  points: z.array(mapPointSchema).min(2).max(64),
  label: mapPointSchema.nullable(),
});

export const mapConnectionSchema = z.object({
  id: z.string().uuid(),
  from: z.string().uuid(),
  to: z.string().uuid(),
  label: z.string().max(200).default(""),
  arrow: mapArrowSchema.default("none"),
  route: mapRouteSchema.nullable().default(null),
});

export const mapContentSchema = z.object({
  title: z.string().trim().min(1),
  arranged: z.boolean(),
  nodes: z.array(mapNodeSchema),
  connections: z.array(mapConnectionSchema),
});

export const mapChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("node"),
    before: mapNodeSchema.nullable(),
    after: mapNodeSchema.nullable(),
  }),
  z.object({
    kind: z.literal("connection"),
    before: mapConnectionSchema.nullable(),
    after: mapConnectionSchema.nullable(),
  }),
  z.object({ kind: z.literal("title"), before: z.string(), after: z.string() }),
  z.object({ kind: z.literal("arranged"), before: z.boolean(), after: z.boolean() }),
]);

export const mapRestorePointSchema = z.object({
  id: z.string().uuid(),
  agent: z.string(),
  createdAt: z.string(),
  summary: z.string(),
  status: z.enum(["open", "dismissed", "undone"]),
  before: mapContentSchema,
  after: z.string(),
  changes: z.array(mapChangeSchema).optional(),
  nodeIds: z.array(z.string().uuid()),
  connectionIds: z.array(z.string().uuid()),
});

export const mapSchema = mapContentSchema.extend({
  version: z.literal(1),
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  revision: z.number().int().nonnegative(),
  agentAccess: z.enum(["read", "edit"]).nullable(),
  trash: z
    .object({ deletionId: z.string().uuid(), deletedAt: z.string() })
    .nullable(),
  restorePoints: z.array(mapRestorePointSchema),
  traces: z.record(z.string(), z.array(headingTraceSchema)).default({}),
});

export const mapOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("add-node"), node: mapNodeSchema }),
  z.object({ kind: z.literal("remove-node"), nodeId: z.string().uuid() }),
  z.object({
    kind: z.literal("move-node"),
    nodeId: z.string().uuid(),
    x: coordinateSchema,
    y: coordinateSchema,
  }),
  z.object({
    kind: z.literal("set-parent"),
    nodeId: z.string().uuid(),
    parentId: z.string().uuid().nullable(),
  }),
  z.object({
    kind: z.literal("set-route"),
    connectionId: z.string().uuid(),
    route: mapRouteSchema.nullable(),
  }),
  z.object({
    kind: z.literal("attach-node"),
    nodeId: z.string().uuid(),
    documentId: z.string().uuid(),
    headingId: z.string().min(1),
    title: z.string(),
    level: z.number().int().min(1).max(6),
    documentTitle: z.string(),
  }),
  z.object({ kind: z.literal("add-connection"), connection: mapConnectionSchema }),
  z.object({
    kind: z.literal("update-connection"),
    connectionId: z.string().uuid(),
    from: z.string().uuid().optional(),
    to: z.string().uuid().optional(),
    label: z.string().max(200).optional(),
    arrow: mapArrowSchema.optional(),
  }),
  z.object({
    kind: z.literal("remove-connection"),
    connectionId: z.string().uuid(),
  }),
  z.object({ kind: z.literal("rename"), title: z.string().trim().min(1) }),
  z.object({ kind: z.literal("arranged"), arranged: z.boolean() }),
]);

export const mapActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("edit"), operations: z.array(mapOperationSchema).min(1) }),
  z.object({
    kind: z.literal("add-headings"),
    headings: z
      .array(z.object({ documentId: z.string().uuid(), headingId: z.string().min(1) }))
      .min(1),
  }),
  z.object({ kind: z.literal("undo") }),
  z.object({ kind: z.literal("redo") }),
  z.object({ kind: z.literal("access"), access: z.enum(["read", "edit"]).nullable() }),
  z.object({ kind: z.literal("delete") }),
  z.object({ kind: z.literal("restore") }),
  z.object({ kind: z.literal("duplicate") }),
  z.object({ kind: z.literal("dismiss-points") }),
  z.object({ kind: z.literal("restore-point"), pointId: z.string().uuid() }),
  z.object({ kind: z.literal("revert-point"), pointId: z.string().uuid() }),
]);

export const minimumStoredZoom = 0.02;

export const mapCameraSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().min(minimumStoredZoom).max(2),
});

export const mapViewStateSchema = z.object({
  camera: mapCameraSchema.nullable().default(null),
  selectedNodeId: z.string().uuid().nullable().default(null),
  readerOpen: z.boolean().default(false),
});

export type MapArrow = z.infer<typeof mapArrowSchema>;
export type MapNode = z.infer<typeof mapNodeSchema>;
export type MapRoute = z.infer<typeof mapRouteSchema>;
export type MapConnection = z.infer<typeof mapConnectionSchema>;
export type MapChange = z.infer<typeof mapChangeSchema>;
export type MapContent = z.infer<typeof mapContentSchema>;
export type MapRestorePoint = z.infer<typeof mapRestorePointSchema>;
export type WritingMap = z.infer<typeof mapSchema>;
export type MapOperation = z.infer<typeof mapOperationSchema>;
export type MapAction = z.infer<typeof mapActionSchema>;
export type MapCamera = z.infer<typeof mapCameraSchema>;
export type MapViewState = z.infer<typeof mapViewStateSchema>;

export type MapNodeStatus = "attached" | "detached" | "trash" | "outside";

export interface HeadingMatch {
  documentId: string;
  headingId: string;
  title: string;
  level: number;
  documentTitle: string;
  likely: boolean;
}

export interface ResolvedMapNode extends MapNode {
  status: MapNodeStatus;
  matches: HeadingMatch[];
  summary: string;
  parentTitle: string | null;
  occurrence: string | null;
  deletionId: string | null;
}

export interface MapSummary {
  id: string;
  title: string;
}

export interface MapRestorePointView
  extends Omit<MapRestorePoint, "before" | "after" | "changes"> {
  laterEdits: boolean;
  removable: boolean;
}

export interface MapSnapshot extends Omit<MapContent, "nodes"> {
  id: string;
  revision: number;
  nodes: ResolvedMapNode[];
  agentAccess: "read" | "edit" | null;
  effectiveAccess: "read" | "edit";
  canUndo: boolean;
  canRedo: boolean;
  points: MapRestorePointView[];
}

export interface MapHeading {
  identity: string;
  title: string;
  level: number;
  summary: string;
  parentTitle: string | null;
  occurrence: string | null;
}

export interface MapDocumentHeadings {
  documentId: string;
  title: string;
  headings: MapHeading[];
}

export function mapContent(map: MapContent): MapContent {
  return {
    title: map.title,
    arranged: map.arranged,
    nodes: map.nodes,
    connections: map.connections,
  };
}

export function contentKey(content: MapContent): string {
  const text = JSON.stringify([
    content.title,
    content.nodes
      .map((node) => [
        node.id,
        node.documentId,
        node.headingId,
        node.x,
        node.y,
        ...(node.parentId ? [node.parentId] : []),
      ])
      .sort((first, second) => String(first[0]).localeCompare(String(second[0]))),
    content.connections
      .map((connection) => [
        connection.id,
        connection.from,
        connection.to,
        connection.label,
        connection.arrow,
        ...(connection.route ? [JSON.stringify(connection.route)] : []),
      ])
      .sort((first, second) => first[0].localeCompare(second[0])),
  ]);
  return textFingerprint(text);
}

export function headingKey(node: Pick<MapNode, "documentId" | "headingId">): string {
  return `${node.documentId}:${node.headingId}`;
}

export function holds(
  nodes: ReadonlyMap<string, Pick<MapNode, "parentId">>,
  containerId: string,
  nodeId: string,
): boolean {
  const visited = new Set<string>();
  let parentId = nodes.get(nodeId)?.parentId ?? null;
  while (parentId && !visited.has(parentId)) {
    if (parentId === containerId) return true;
    visited.add(parentId);
    parentId = nodes.get(parentId)?.parentId ?? null;
  }
  return false;
}

export function withContents(
  nodes: readonly Pick<MapNode, "id" | "parentId">[],
  identities: Iterable<string>,
): Set<string> {
  const contents = new Map<string, string[]>();
  for (const node of nodes)
    if (node.parentId)
      contents.set(node.parentId, [...(contents.get(node.parentId) ?? []), node.id]);
  const included = new Set(identities);
  for (const identity of included)
    for (const child of contents.get(identity) ?? []) included.add(child);
  return included;
}

export function applyMapOperations<Node extends MapNode>(
  content: Omit<MapContent, "nodes"> & { nodes: Node[] },
  operations: MapOperation[],
  createNode: (node: MapNode) => Node,
): Omit<MapContent, "nodes"> & { nodes: Node[] } {
  let { title, arranged } = content;
  const nodes = new Map(content.nodes.map((node) => [node.id, node]));
  const connections = new Map(
    content.connections.map((connection) => [connection.id, connection]),
  );
  const headings = new Map(content.nodes.map((node) => [headingKey(node), node.id]));
  for (const operation of operations) {
    if (operation.kind === "rename") title = operation.title;
    if (operation.kind === "arranged") arranged = operation.arranged;
    if (operation.kind === "add-node") {
      const key = headingKey(operation.node);
      if (nodes.has(operation.node.id) || headings.has(key)) continue;
      const { parentId } = operation.node;
      nodes.set(
        operation.node.id,
        createNode({
          ...operation.node,
          parentId: parentId && nodes.has(parentId) ? parentId : null,
        }),
      );
      headings.set(key, operation.node.id);
    }
    if (operation.kind === "remove-node") {
      const node = nodes.get(operation.nodeId);
      if (!node) continue;
      nodes.delete(node.id);
      headings.delete(headingKey(node));
      for (const child of nodes.values())
        if (child.parentId === node.id)
          nodes.set(child.id, { ...child, parentId: node.parentId });
      for (const connection of connections.values())
        if (connection.from === node.id || connection.to === node.id)
          connections.delete(connection.id);
    }
    if (operation.kind === "move-node") {
      const node = nodes.get(operation.nodeId);
      if (node) nodes.set(node.id, { ...node, x: operation.x, y: operation.y });
    }
    if (operation.kind === "set-parent") {
      const node = nodes.get(operation.nodeId);
      const { parentId } = operation;
      if (!node || parentId === node.id) continue;
      if (parentId && (!nodes.has(parentId) || holds(nodes, node.id, parentId))) continue;
      nodes.set(node.id, { ...node, parentId });
    }
    if (operation.kind === "set-route") {
      const connection = connections.get(operation.connectionId);
      if (connection)
        connections.set(connection.id, { ...connection, route: operation.route });
    }
    if (operation.kind === "attach-node") {
      const node = nodes.get(operation.nodeId);
      const owner = headings.get(headingKey(operation));
      if (!node || (owner && owner !== node.id)) continue;
      headings.delete(headingKey(node));
      headings.set(headingKey(operation), node.id);
      const { documentId, headingId, title, level, documentTitle } = operation;
      nodes.set(node.id, {
        ...node,
        ...createNode({ ...node, documentId, headingId, title, level, documentTitle }),
      });
    }
    if (operation.kind === "add-connection") {
      const connection = operation.connection;
      if (
        !connections.has(connection.id) &&
        connection.from !== connection.to &&
        nodes.has(connection.from) &&
        nodes.has(connection.to)
      )
        connections.set(connection.id, connection);
    }
    if (operation.kind === "update-connection") {
      const connection = connections.get(operation.connectionId);
      if (!connection) continue;
      const next = {
        ...connection,
        from: operation.from ?? connection.from,
        to: operation.to ?? connection.to,
        label: operation.label ?? connection.label,
        arrow: operation.arrow ?? connection.arrow,
        route: operation.from || operation.to ? null : connection.route,
      };
      if (next.from !== next.to && nodes.has(next.from) && nodes.has(next.to))
        connections.set(next.id, next);
    }
    if (operation.kind === "remove-connection")
      connections.delete(operation.connectionId);
  }
  return {
    title,
    arranged,
    nodes: [...nodes.values()],
    connections: [...connections.values()],
  };
}

export function nodeTitle(node: Pick<MapNode, "title">): string {
  return node.title.trim() || "Untitled heading";
}

export function connectionSentence(
  connection: MapConnection,
  nodes: ReadonlyMap<string, Pick<MapNode, "title">>,
): string {
  const from = nodeTitle(nodes.get(connection.from) ?? { title: "" });
  const to = nodeTitle(nodes.get(connection.to) ?? { title: "" });
  const link =
    connection.arrow === "forward"
      ? "points to"
      : connection.arrow === "both"
        ? "connects both ways with"
        : "connects to";
  return `${from} ${link} ${to}${connection.label ? `, ${connection.label}` : ""}`;
}
