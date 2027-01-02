import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { arrangeMap } from "./map-arrange";
import type { MapShape } from "./map-arrange";
import { layoutReport } from "./map-inspect";
import {
  gridPlacement,
  makeRoom,
  mapFrames,
  nearbyPlacement,
  openPlacement,
  placeInside,
} from "./map-layout";
import {
  applyMapOperations,
  connectionSentence,
  contentKey,
  headingKey,
  holds,
  mapContent,
  mapSchema,
  nodeTitle,
  withContents,
} from "./maps";
import type {
  MapAction,
  MapConnection,
  MapContent,
  MapDocumentHeadings,
  MapHeading,
  MapNode,
  MapOperation,
  MapRestorePoint,
  MapSnapshot,
  ResolvedMapNode,
  WritingMap,
} from "./maps";
import type { NativeDocument } from "./native-schema";
import { headingTraces, rankHeadings, rememberHeading, returningHeading } from "./heading-history";
import type { HeadingTrace, TracedHeading } from "./heading-history";
import { contentChanges, invertChanges, replayHistory, revertChanges } from "./map-history";
import type { MapRecord, MapStep } from "./map-history";
import { toolSchemas } from "./tool-contract";

const restorePointLimit = 20;
const summaryLength = 200;
const layoutAttemptLimit = 3;

interface StoredMap {
  map: WritingMap;
  undo: MapStep[];
  redo: MapStep[];
}

export interface MapDocument {
  title: string;
  deletionId: string | null;
  content: NativeDocument["content"] | null;
}

export interface MapLibrary {
  document: (documentId: string) => MapDocument | null;
  spaceDocuments: (spaceId: string) => string[];
  spaces: () => string[];
  agentEdits: () => boolean;
  agentName: (agentId: string | undefined) => string | null;
  shape?: (spaceId: string) => MapShape | undefined;
  fail: (error: unknown) => void;
}

const contentNodeSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
    attrs: z.record(z.string(), z.json()).optional(),
    content: z.array(z.json()).optional(),
  })
  .passthrough();

const headingCache = new WeakMap<object, MapHeading[]>();

function contentText(value: unknown): string {
  const node = contentNodeSchema.safeParse(value);
  if (!node.success) return "";
  if (node.data.text !== undefined) return node.data.text;
  if (node.data.type === "hard_break") return " ";
  if (node.data.type === "math") return String(node.data.attrs?.value ?? "");
  return (node.data.content ?? []).map(contentText).join("");
}

export function documentHeadings(
  content: NativeDocument["content"] | null,
): MapHeading[] {
  if (!content || typeof content !== "object") return [];
  const saved = headingCache.get(content);
  if (saved) return saved;
  const headings: MapHeading[] = [];
  const ancestors: MapHeading[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const node = value as {
      type?: unknown;
      attrs?: Record<string, unknown>;
      content?: unknown;
    };
    if (node.type === "heading" && typeof node.attrs?.identity === "string") {
      const level = Number(node.attrs.level);
      while (ancestors.length && ancestors.at(-1)!.level >= level) ancestors.pop();
      const heading: MapHeading = {
        identity: node.attrs.identity,
        title: contentText(value),
        level,
        summary: "",
        parentTitle: ancestors.at(-1)?.title ?? null,
        occurrence: null,
      };
      headings.push(heading);
      ancestors.push(heading);
      return;
    }
    if (node.type === "table") return;
    const heading = headings.at(-1);
    if (node.type === "paragraph" && heading && !heading.summary)
      heading.summary = contentText(value).replace(/\s+/g, " ").trim().slice(0, summaryLength);
    if (Array.isArray(node.content)) node.content.forEach(visit);
  };
  visit(content);
  const repeated = new Map<string, MapHeading[]>();
  for (const heading of headings) {
    const key = JSON.stringify([heading.parentTitle, heading.title]);
    repeated.set(key, [...(repeated.get(key) ?? []), heading]);
  }
  for (const group of repeated.values())
    if (group.length > 1)
      group.forEach((heading, index) => {
        heading.occurrence = `${index + 1} of ${group.length}`;
      });
  headingCache.set(content, headings);
  return headings;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function connectionKey({ route: _route, ...connection }: MapConnection): string {
  return JSON.stringify(connection);
}

function changeSummary(before: MapContent, after: MapContent): string {
  const previousNodes = new Map(before.nodes.map((node) => [node.id, node]));
  const previousConnections = new Map(
    before.connections.map((connection) => [connection.id, connection]),
  );
  const nextNodes = new Set(after.nodes.map((node) => node.id));
  const nextConnections = new Set(after.connections.map((connection) => connection.id));
  const counts = [
    [
      "added",
      after.nodes.filter((node) => !previousNodes.has(node.id)).length,
      after.connections.filter((connection) => !previousConnections.has(connection.id)).length,
    ],
    [
      "changed",
      after.nodes.filter((node) => {
        const previous = previousNodes.get(node.id);
        return (
          previous &&
          (headingKey(previous) !== headingKey(node) || previous.parentId !== node.parentId)
        );
      }).length,
      after.connections.filter((connection) => {
        const previous = previousConnections.get(connection.id);
        return previous && connectionKey(previous) !== connectionKey(connection);
      }).length,
    ],
    [
      "removed",
      before.nodes.filter((node) => !nextNodes.has(node.id)).length,
      before.connections.filter((connection) => !nextConnections.has(connection.id)).length,
    ],
  ] as const;
  const parts = counts.flatMap(([verb, nodes, connections]) =>
    nodes || connections
      ? [
          `${verb} ${[
            ...(nodes ? [plural(nodes, "node")] : []),
            ...(connections ? [plural(connections, "connection")] : []),
          ].join(" and ")}`,
        ]
      : [],
  );
  if (before.title !== after.title) parts.push("renamed the map");
  return parts.join(", ") || "rearranged the map";
}

export class MapStore {
  private maps = new Map<string, StoredMap>();
  private unreadable: { id: string; error: string }[] = [];
  private layoutAttempts = new Map<string, number>();

  constructor(private readonly library: MapLibrary) {}

  async initialize(): Promise<void> {
    const stored = z
      .object({
        maps: z.array(z.unknown()),
        unreadable: z.array(z.object({ id: z.string(), error: z.string() })),
      })
      .parse(await invoke("read_maps"));
    this.unreadable = stored.unreadable;
    for (const value of stored.maps) {
      const parsed = mapSchema.safeParse(value);
      if (parsed.success)
        this.maps.set(parsed.data.id, {
          map: parsed.data,
          ...replayHistory(await this.storedHistory(parsed.data.id)),
        });
      else
        this.unreadable.push({
          id: String((value as { id?: unknown }).id),
          error: parsed.error.issues[0]?.message ?? "The map is invalid.",
        });
    }
    if (this.unreadable.length)
      this.library.fail(
        `${plural(this.unreadable.length, "map file")} could not be read. The original files are unchanged in the maps folder.`,
      );
  }

  private async storedHistory(mapId: string): Promise<string> {
    try {
      return z.string().parse(await invoke("read_map_history", { mapId }));
    } catch (error) {
      this.library.fail(error);
      return "";
    }
  }

  private async remember(mapId: string, record: MapRecord): Promise<void> {
    try {
      await invoke("append_map_history", { mapId, record });
    } catch (error) {
      this.library.fail(error);
    }
  }

  private entry(mapId: string): StoredMap {
    const entry = this.maps.get(mapId);
    if (!entry) throw Error("This map is unavailable. Read maps_list.");
    return entry;
  }

  private live(mapId: string): StoredMap {
    const entry = this.entry(mapId);
    if (entry.map.trash) throw Error("This map is in Trash. Use map_restore first.");
    return entry;
  }

  private traced(map: WritingMap): WritingMap {
    const traces = { ...map.traces };
    let changed = false;
    for (const node of map.nodes) {
      const content = this.library.document(node.documentId)?.content;
      const trace = headingTraces(content).get(node.headingId);
      if (!trace || (!trace.title && !trace.body)) continue;
      const key = headingKey(node);
      const history = traces[key] ?? [];
      const next = rememberHeading(history, trace);
      if (next === history) continue;
      traces[key] = next;
      changed = true;
    }
    return changed ? { ...map, traces } : map;
  }

  private async commit(entry: StoredMap, map: WritingMap): Promise<void> {
    const next = this.traced(map);
    await invoke("store_map", { map: next });
    entry.map = next;
  }

  private spaceHeadings(spaceId: string): TracedHeading[] {
    return this.library.spaceDocuments(spaceId).flatMap((documentId) => {
      const document = this.library.document(documentId);
      return document && !document.deletionId
        ? [...headingTraces(document.content)].map(([headingId, trace]) => ({
            documentId,
            headingId,
            trace,
          }))
        : [];
    });
  }

  private history(map: WritingMap, node: MapNode): HeadingTrace[] {
    return (
      map.traces[headingKey(node)] ?? [
        {
          title: node.title,
          level: node.level,
          parent: null,
          previous: null,
          next: null,
          body: "",
          words: [],
        },
      ]
    );
  }

  private withStatuses(
    points: MapRestorePoint[],
    changes: MapStep["points"],
    direction: "before" | "after",
  ): MapRestorePoint[] {
    return points.map((point) => {
      const status = changes.find((change) => change.id === point.id)?.[direction];
      if (!status || (point.status === "dismissed" && status === "open")) return point;
      return { ...point, status };
    });
  }

  private changed(map: WritingMap, content: MapContent): WritingMap {
    return {
      ...map,
      ...content,
      revision: map.revision + 1,
      updatedAt: new Date().toISOString(),
    };
  }

  private async record(entry: StoredMap, next: WritingMap): Promise<void> {
    const previous = new Map(entry.map.restorePoints.map((point) => [point.id, point.status]));
    const step: MapStep = {
      changes: contentChanges(mapContent(entry.map), mapContent(next)),
      points: next.restorePoints.flatMap((point) => {
        const before = previous.get(point.id) ?? "undone";
        return before === point.status ? [] : [{ id: point.id, before, after: point.status }];
      }),
    };
    await this.commit(entry, next);
    if (!step.changes.length && !step.points.length) return;
    entry.undo.push(step);
    entry.redo = [];
    await this.remember(next.id, { kind: "step", ...step });
  }

  private async travel(entry: StoredMap, direction: "undo" | "redo"): Promise<void> {
    const source = direction === "undo" ? entry.undo : entry.redo;
    const destination = direction === "undo" ? entry.redo : entry.undo;
    const step = source.at(-1);
    if (!step) return;
    const changes = direction === "undo" ? step.changes : invertChanges(step.changes);
    const next = this.changed(
      entry.map,
      revertChanges(mapContent(entry.map), changes, false).content,
    );
    next.restorePoints = this.withStatuses(
      entry.map.restorePoints,
      step.points,
      direction === "undo" ? "before" : "after",
    );
    await this.commit(entry, next);
    source.pop();
    destination.push(step);
    await this.remember(next.id, { kind: direction });
  }

  list(spaceId: string): { maps: WritingMap[]; trash: WritingMap[] } {
    const maps = [...this.maps.values()]
      .map((entry) => entry.map)
      .filter((map) => map.spaceId === spaceId);
    return {
      maps: maps
        .filter((map) => !map.trash)
        .sort((first, second) => first.createdAt.localeCompare(second.createdAt)),
      trash: maps
        .filter((map) => map.trash)
        .sort((first, second) => second.trash!.deletedAt.localeCompare(first.trash!.deletedAt)),
    };
  }

  belongs(mapId: string, spaceId: string): boolean {
    const map = this.maps.get(mapId)?.map;
    return Boolean(map && !map.trash && map.spaceId === spaceId);
  }

  private resolve(map: WritingMap): ResolvedMapNode[] {
    const members = new Set(this.library.spaceDocuments(map.spaceId));
    const used = new Set(map.nodes.map(headingKey));
    let unused: TracedHeading[] | null = null;
    const matches = (node: MapNode) => {
      unused ??= this.spaceHeadings(map.spaceId).filter((heading) => !used.has(headingKey(heading)));
      return rankHeadings(node, this.history(map, node), unused).map(({ heading, likely }) => ({
        documentId: heading.documentId,
        headingId: heading.headingId,
        title: heading.trace.title,
        level: heading.trace.level,
        documentTitle: this.library.document(heading.documentId)!.title,
        likely,
      }));
    };
    return map.nodes.map((node) => {
      const document = this.library.document(node.documentId);
      const heading = document
        ? documentHeadings(document.content).find(
            (candidate) => candidate.identity === node.headingId,
          )
        : undefined;
      const status = !document
        ? "outside"
        : document.deletionId
          ? "trash"
          : !members.has(node.documentId)
            ? "outside"
            : document.content && !heading
              ? "detached"
              : "attached";
      return {
        ...node,
        title: heading?.title ?? node.title,
        level: heading?.level ?? node.level,
        summary: heading?.summary ?? "",
        documentTitle: document?.title ?? node.documentTitle,
        parentTitle: heading?.parentTitle ?? null,
        occurrence: heading?.occurrence ?? null,
        deletionId: document?.deletionId ?? null,
        status,
        matches: status === "detached" ? matches(node) : [],
      };
    });
  }

  private defaultAccess(): "read" | "edit" {
    return this.library.agentEdits() ? "edit" : "read";
  }

  private access(map: WritingMap): "read" | "edit" {
    return map.agentAccess ?? this.defaultAccess();
  }

  private reattached(map: WritingMap): WritingMap {
    const resolved = this.resolve(map);
    const lost = ({ status, title }: ResolvedMapNode) =>
      status === "detached" || (status === "attached" && !title);
    if (!resolved.some(lost)) return map;
    const headings = this.spaceHeadings(map.spaceId).filter((heading) => heading.trace.title);
    const used = new Set(map.nodes.map(headingKey));
    let changed = false;
    const nodes = map.nodes.map((node, index): MapNode => {
      if (!lost(resolved[index])) return node;
      const found = returningHeading(node, map.traces[headingKey(node)] ?? [], headings);
      if (!found || used.has(headingKey(found))) return node;
      used.add(headingKey(found));
      changed = true;
      return {
        ...node,
        documentId: found.documentId,
        headingId: found.headingId,
        title: found.trace.title,
        level: found.trace.level,
        documentTitle: this.library.document(found.documentId)!.title,
      };
    });
    return changed ? { ...map, nodes, revision: map.revision + 1 } : map;
  }

  async refresh(): Promise<boolean> {
    let changed = false;
    for (const entry of this.maps.values()) {
      if (entry.map.trash) continue;
      const map = this.reattached(entry.map);
      const resolved = this.resolve(map);
      const nodes = map.nodes.map((node, index): MapNode => {
        const { title, level, documentTitle } = resolved[index];
        return title === node.title && level === node.level && documentTitle === node.documentTitle
          ? node
          : { ...node, title, level, documentTitle };
      });
      const titled = nodes.some((node, index) => node !== map.nodes[index]) ? { ...map, nodes } : map;
      const next = this.traced(titled);
      if (next === entry.map) continue;
      await this.commit(entry, next);
      changed = true;
    }
    return changed;
  }

  snapshot(mapId: string): MapSnapshot {
    const { map, undo, redo } = this.live(mapId);
    const current = contentKey(mapContent(map));
    return {
      id: map.id,
      title: map.title,
      arranged: map.arranged,
      revision: map.revision,
      nodes: this.resolve(map),
      connections: map.connections,
      agentAccess: map.agentAccess,
      effectiveAccess: this.access(map),
      canUndo: undo.length > 0,
      canRedo: redo.length > 0,
      points: map.restorePoints.map(({ before: _before, after, changes, ...point }) => ({
        ...point,
        laterEdits: after !== current,
        removable: Boolean(changes),
      })),
    };
  }

  headings(spaceId: string): MapDocumentHeadings[] {
    return this.library.spaceDocuments(spaceId).flatMap((documentId) => {
      const document = this.library.document(documentId);
      return document && !document.deletionId
        ? [{ documentId, title: document.title, headings: documentHeadings(document.content) }]
        : [];
    });
  }

  private uniqueTitle(spaceId: string, title: string): string {
    const titles = new Set(this.list(spaceId).maps.map((map) => map.title));
    if (!titles.has(title)) return title;
    let index = 2;
    while (titles.has(`${title} ${index}`)) index += 1;
    return `${title} ${index}`;
  }

  async create(
    spaceId: string,
    title: string,
    content: Pick<MapContent, "nodes" | "connections" | "arranged"> = {
      nodes: [],
      connections: [],
      arranged: false,
    },
  ): Promise<WritingMap> {
    const now = new Date().toISOString();
    const map = mapSchema.parse({
      version: 1,
      id: crypto.randomUUID(),
      spaceId,
      title: this.uniqueTitle(spaceId, title.trim()),
      createdAt: now,
      updatedAt: now,
      revision: 0,
      agentAccess: null,
      trash: null,
      restorePoints: [],
      ...content,
    });
    const traced = this.traced(map);
    await invoke("store_map", { map: traced });
    this.maps.set(map.id, { map: traced, undo: [], redo: [] });
    return traced;
  }

  async act(
    mapId: string,
    action: MapAction,
    onKept?: (kept: number) => void,
  ): Promise<WritingMap> {
    if (action.kind === "restore") {
      const entry = this.entry(mapId);
      if (entry.map.trash)
        await this.commit(entry, { ...entry.map, trash: null, revision: entry.map.revision + 1 });
      return entry.map;
    }
    const entry = this.live(mapId);
    const map = entry.map;
    if (action.kind === "add-headings") {
      const headings = action.headings.flatMap((heading) =>
        map.nodes.some((node) => headingKey(node) === headingKey(heading))
          ? []
          : [this.reference(map.spaceId, heading.documentId, heading.headingId)],
      );
      if (!headings.length) return map;
      const points = map.nodes.length
        ? openPlacement(map.nodes, headings.length)
        : gridPlacement([], headings.length, { x: 0, y: 0 });
      return this.act(mapId, {
        kind: "edit",
        operations: headings.map((heading, index) => ({
          kind: "add-node",
          node: { id: crypto.randomUUID(), parentId: null, ...heading, ...points[index] },
        })),
      });
    }
    if (action.kind === "duplicate") {
      const identities = new Map(map.nodes.map((node) => [node.id, crypto.randomUUID()]));
      return this.create(map.spaceId, `${map.title} copy`, {
        arranged: map.arranged,
        nodes: map.nodes.map((node) => ({
          ...node,
          id: identities.get(node.id)!,
          parentId: node.parentId && identities.get(node.parentId)!,
        })),
        connections: map.connections.map((connection) => ({
          ...connection,
          id: crypto.randomUUID(),
          from: identities.get(connection.from)!,
          to: identities.get(connection.to)!,
        })),
      });
    }
    if (action.kind === "edit") {
      const content = applyMapOperations(mapContent(map), action.operations, (node) => node);
      if (
        contentKey(content) !== contentKey(mapContent(map)) ||
        content.arranged !== map.arranged
      )
        await this.record(entry, this.changed(map, content));
    }
    if (action.kind === "undo" || action.kind === "redo") await this.travel(entry, action.kind);
    if (action.kind === "access")
      await this.commit(entry, { ...map, agentAccess: action.access });
    if (action.kind === "delete")
      await this.commit(entry, {
        ...map,
        revision: map.revision + 1,
        trash: { deletionId: crypto.randomUUID(), deletedAt: new Date().toISOString() },
      });
    if (action.kind === "dismiss-points")
      await this.commit(entry, {
        ...map,
        restorePoints: map.restorePoints.map((point) =>
          point.status === "open" ? { ...point, status: "dismissed" } : point,
        ),
      });
    if (action.kind === "restore-point") {
      const index = map.restorePoints.findIndex((point) => point.id === action.pointId);
      if (index < 0) throw Error("This restore point is no longer available.");
      const next = this.changed(map, map.restorePoints[index].before);
      next.restorePoints = map.restorePoints.map((point, position) =>
        position >= index ? { ...point, status: "undone" } : point,
      );
      await this.record(entry, next);
    }
    if (action.kind === "revert-point") {
      const point = map.restorePoints.find((candidate) => candidate.id === action.pointId);
      if (!point?.changes) throw Error("This agent change can no longer be removed on its own.");
      const reverted = revertChanges(mapContent(map), point.changes, true);
      const next = this.changed(map, reverted.content);
      next.restorePoints = map.restorePoints.map((candidate) =>
        candidate.id === point.id ? { ...candidate, status: "undone" } : candidate,
      );
      await this.record(entry, next);
      onKept?.(reverted.kept);
    }
    return entry.map;
  }

  private reference(spaceId: string, documentId: string, headingId: string) {
    const document = this.library.document(documentId);
    if (!document || document.deletionId || !this.library.spaceDocuments(spaceId).includes(documentId))
      throw Error(`Document ${documentId} is outside this map's Space.`);
    const heading = documentHeadings(document.content).find(
      (candidate) => candidate.identity === headingId,
    );
    if (!heading)
      throw Error(
        `Heading ${headingId} is not in ${document.title}. Read document_read.native.outline for heading identities.`,
      );
    return {
      documentId,
      headingId,
      title: heading.title,
      level: heading.level,
      documentTitle: document.title,
    };
  }

  private layout(map: WritingMap, nodes: readonly ResolvedMapNode[], revised: boolean) {
    const report = layoutReport(nodes, map.connections);
    if (!revised) return report;
    const attempt =
      report.status === "clear" ? 0 : (this.layoutAttempts.get(map.id) ?? 0) + 1;
    this.layoutAttempts.set(map.id, attempt);
    return { ...report, nextStep: this.nextLayoutStep(map, attempt) };
  }

  private nextLayoutStep(map: WritingMap, attempt: number): string {
    if (!attempt) return "The layout is clear. The map is ready for the writer.";
    if (map.arranged)
      return "The writer arranged this map by hand. Leave the positions unchanged and tell the writer what remains.";
    if (attempt >= layoutAttemptLimit)
      return "Stop revising the layout. Tell the writer which problems remain.";
    return `Improve the layout before you tell the writer the map is ready. This was attempt ${attempt} of ${layoutAttemptLimit}. Use put_inside where one card holds others, and remove only the connections that this replaces. You can also set direction. Send tidy true with the change. Keep every true relationship.`;
  }

  private describe(map: WritingMap, revised = false) {
    const nodes = this.resolve(map);
    const named = new Map(nodes.map((node) => [node.id, node]));
    return {
      mapId: map.id,
      spaceId: map.spaceId,
      title: map.title,
      revision: map.revision,
      agentAccess: this.access(map),
      handArranged: map.arranged,
      updatedAt: map.updatedAt,
      layout: this.layout(map, nodes, revised),
      nodes: nodes.map(({ deletionId: _deletionId, summary: _summary, matches, ...node }) =>
        node.status === "detached" ? { ...node, matches } : node,
      ),
      connections: map.connections.map(({ route: _route, ...connection }) => ({
        ...connection,
        description: connectionSentence({ ...connection, route: null }, named),
      })),
    };
  }

  async control(
    method: string,
    parameters: unknown,
    defaultSpaceId: string,
    agentId?: string,
  ): Promise<unknown> {
    if (method === "maps_list") {
      const { spaceId } = toolSchemas.maps_list.parse(parameters);
      const spaceIds = spaceId ? [spaceId] : this.library.spaces();
      return {
        maps: spaceIds.flatMap((identity) =>
          this.list(identity).maps.map((map) => ({
            mapId: map.id,
            spaceId: map.spaceId,
            title: map.title,
            revision: map.revision,
            agentAccess: this.access(map),
            nodeCount: map.nodes.length,
            connectionCount: map.connections.length,
            updatedAt: map.updatedAt,
          })),
        ),
        trash: spaceIds.flatMap((identity) =>
          this.list(identity).trash.map((map) => ({
            mapId: map.id,
            spaceId: map.spaceId,
            title: map.title,
            ...map.trash,
          })),
        ),
        unreadable: this.unreadable,
      };
    }
    if (method === "map_read") {
      const { mapId } = toolSchemas.map_read.parse(parameters);
      return this.describe(this.live(mapId).map);
    }
    if (method === "map_create") {
      const parsed = toolSchemas.map_create.parse(parameters);
      const spaceId = parsed.spaceId ?? defaultSpaceId;
      if (!this.library.spaces().includes(spaceId)) throw Error("This Space is unavailable.");
      this.requireAccess(this.defaultAccess(), agentId);
      const nodes: MapNode[] = [];
      for (const node of parsed.nodes ?? []) {
        const reference = this.reference(spaceId, node.documentId, node.headingId);
        if (nodes.some((candidate) => headingKey(candidate) === headingKey(reference)))
          throw Error(`${nodeTitle(reference)} appears more than once. Use each heading once per map.`);
        nodes.push({
          id: node.nodeId ?? crypto.randomUUID(),
          parentId: null,
          ...reference,
          x: 0,
          y: 0,
        });
      }
      if (new Set(nodes.map((node) => node.id)).size !== nodes.length)
        throw Error("Each nodeId must be unique.");
      const identity = (value: { nodeId: string } | { documentId: string; headingId: string }) => {
        const node = nodes.find((candidate) =>
          "nodeId" in value ? candidate.id === value.nodeId : headingKey(candidate) === headingKey(value),
        );
        if (!node) throw Error("A connection or container refers to a node outside this map.");
        return node.id;
      };
      let grouped = nodes;
      for (const [index, node] of (parsed.nodes ?? []).entries())
        if (node.inside)
          grouped = this.grouped(grouped, nodes[index].id, identity(node.inside));
      const connections = (parsed.connections ?? []).map((connection) => {
        const from = identity(connection.from);
        const to = identity(connection.to);
        if (from === to) throw Error("A connection needs two different nodes.");
        return {
          id: crypto.randomUUID(),
          from,
          to,
          label: connection.label ?? "",
          arrow: connection.arrow ?? ("none" as const),
          route: null,
        };
      });
      const arranged = applyMapOperations(
        { title: parsed.title, arranged: false, nodes: grouped, connections },
        await arrangeMap(grouped, connections, {
          shape: this.library.shape?.(spaceId),
          direction: parsed.direction,
        }),
        (node) => node,
      );
      this.requireAccess(this.defaultAccess(), agentId);
      return this.describe(
        await this.create(spaceId, parsed.title, {
          arranged: false,
          nodes: arranged.nodes,
          connections: arranged.connections,
        }),
        true,
      );
    }
    if (method === "map_restore") {
      const parsed = toolSchemas.map_restore.parse(parameters);
      const { map } = this.entry(parsed.mapId);
      this.requireAccess(this.access(map), agentId);
      if (map.trash?.deletionId !== parsed.deletionId)
        throw Error("The Trash entry changed. Read maps_list before restoring this map.");
      return this.describe(await this.act(parsed.mapId, { kind: "restore" }));
    }
    if (method === "map_delete") {
      const parsed = toolSchemas.map_delete.parse(parameters);
      const { map } = this.live(parsed.mapId);
      this.requireAccess(this.access(map), agentId);
      this.requireRevision(map, parsed.revision);
      const deleted = await this.act(parsed.mapId, { kind: "delete" });
      return { mapId: deleted.id, ...deleted.trash };
    }
    if (method === "map_update") return this.agentUpdate(parameters, agentId);
    throw Error("This map operation is unavailable.");
  }

  private grouped(nodes: MapNode[], nodeId: string, containerId: string): MapNode[] {
    const places = new Map(nodes.map((node) => [node.id, node]));
    if (nodeId === containerId || holds(places, nodeId, containerId))
      throw Error(`${nodeTitle(places.get(nodeId)!)} cannot be inside itself or a card it holds.`);
    return nodes.map((node) => (node.id === nodeId ? { ...node, parentId: containerId } : node));
  }

  private placeChanges(
    content: MapContent,
    unplaced: readonly string[],
    inside: ReadonlySet<string>,
    room: boolean,
  ): MapOperation[] {
    let nodes = content.nodes;
    const known = new Map(nodes.map((node) => [node.id, node]));
    const depth = (id: string) => nodes.filter((node) => holds(known, node.id, id)).length;
    const arrivals = new Map<string, string[]>();
    for (const id of inside) {
      const containerId = known.get(id)?.parentId;
      if (containerId) arrivals.set(containerId, [...(arrivals.get(containerId) ?? []), id]);
    }
    const containers = [...arrivals.keys()].sort((first, second) => depth(second) - depth(first));
    const fill = (places: MapNode[], makesRoom: boolean) => {
      let next = places;
      const local = containers.filter((id) => places.some((node) => node.id === id));
      for (const id of local) next = placeInside(next, id, arrivals.get(id)!, false);
      if (makesRoom) for (const id of local) next = makeRoom(next, id);
      const changed = new Map(next.map((node) => [node.id, node]));
      nodes = nodes.map((node) => changed.get(node.id) ?? node);
    };
    const waiting = unplaced.filter((id) => known.has(id) && !inside.has(id));
    const pending = new Set(withContents(nodes, waiting));
    for (const id of waiting) {
      const moving = withContents(nodes, [id]);
      fill(nodes.filter((node) => moving.has(node.id)), true);
      const placed = nodes.filter((node) => !pending.has(node.id));
      const neighbours = content.connections.flatMap(({ from, to }) => {
        const other = moving.has(from) ? to : moving.has(to) ? from : null;
        return placed.filter((node) => node.id === other);
      });
      const frame = mapFrames(nodes).get(id)!;
      const target = nearbyPlacement(placed, neighbours, null, {
        width: frame.right - frame.left,
        height: frame.bottom - frame.top,
      });
      nodes = nodes.map((node) =>
        moving.has(node.id)
          ? { ...node, x: node.x + target.x - frame.left, y: node.y + target.y - frame.top }
          : node,
      );
      for (const identity of moving) pending.delete(identity);
      if (room) nodes = makeRoom(nodes, id);
    }
    const settled = withContents(nodes, waiting);
    fill(nodes.filter((node) => !settled.has(node.id)), room);
    const previous = new Map(content.nodes.map((node) => [node.id, node]));
    return nodes.flatMap((node): MapOperation[] => {
      const before = previous.get(node.id)!;
      return node.x === before.x && node.y === before.y
        ? []
        : [{ kind: "move-node", nodeId: node.id, x: node.x, y: node.y }];
    });
  }

  private requireAccess(access: "read" | "edit", agentId?: string): string {
    const agent = this.library.agentName(agentId);
    if (!agent)
      throw Error("Connect your named agent with agent_connect before changing a map.");
    if (access !== "edit")
      throw Error("The writer has not allowed agents to change maps. Ask the writer to change map access.");
    return agent;
  }

  private requireRevision(map: WritingMap, revision: number): void {
    if (map.revision !== revision)
      throw Error(`The map changed. Its revision is ${map.revision}. Read map_read and try again.`);
  }

  private async agentUpdate(parameters: unknown, agentId?: string): Promise<unknown> {
    const parsed = toolSchemas.map_update.parse(parameters);
    const entry = this.live(parsed.mapId);
    const map = entry.map;
    const agent = this.requireAccess(this.access(map), agentId);
    this.requireRevision(map, parsed.revision);
    const before = mapContent(map);
    let content = before;
    const apply = (operation: MapOperation) => {
      content = applyMapOperations(content, [operation], (node) => node);
    };
    const requireNode = (nodeId: string) => {
      const node = content.nodes.find((candidate) => candidate.id === nodeId);
      if (!node) throw Error(`Node ${nodeId} is not on this map.`);
      return node;
    };
    const requireConnection = (connectionId: string) => {
      const connection = content.connections.find((candidate) => candidate.id === connectionId);
      if (!connection) throw Error(`Connection ${connectionId} is not on this map.`);
      return connection;
    };
    const unplaced: string[] = [];
    const inside = new Set<string>();
    for (const operation of parsed.operations) {
      if (operation.op === "add_node") {
        const reference = this.reference(map.spaceId, operation.documentId, operation.headingId);
        if (content.nodes.some((node) => headingKey(node) === headingKey(reference)))
          throw Error(`${nodeTitle(reference)} is already on this map.`);
        const id = operation.nodeId ?? crypto.randomUUID();
        if (content.nodes.some((node) => node.id === id)) throw Error(`Node ${id} already exists.`);
        const containerId = operation.inside ? requireNode(operation.inside).id : null;
        apply({
          kind: "add-node",
          node: { id, ...reference, parentId: containerId, x: 0, y: 0 },
        });
        if (containerId) inside.add(id);
        else unplaced.push(id);
      }
      if (operation.op === "remove_node")
        apply({ kind: "remove-node", nodeId: requireNode(operation.nodeId).id });
      if (operation.op === "put_inside") {
        const node = requireNode(operation.nodeId);
        if (map.arranged && before.nodes.some((candidate) => candidate.id === node.id))
          throw Error("The writer arranged this map by hand. Suggest the grouping to the writer.");
        inside.delete(node.id);
        if (operation.containerId) {
          const containerId = requireNode(operation.containerId).id;
          content = { ...content, nodes: this.grouped(content.nodes, node.id, containerId) };
          inside.add(node.id);
        } else if (node.parentId) {
          apply({ kind: "set-parent", nodeId: node.id, parentId: null });
          unplaced.push(node.id);
        }
      }
      if (operation.op === "attach_node") {
        const node = requireNode(operation.nodeId);
        const reference = this.reference(map.spaceId, operation.documentId, operation.headingId);
        if (content.nodes.some((other) => other.id !== node.id && headingKey(other) === headingKey(reference)))
          throw Error(`${nodeTitle(reference)} is already on this map.`);
        apply({ kind: "attach-node", nodeId: node.id, ...reference });
      }
      if (operation.op === "connect") {
        const from = requireNode(operation.from).id;
        const to = requireNode(operation.to).id;
        if (from === to) throw Error("A connection needs two different nodes.");
        const label = operation.label ?? "";
        const arrow = operation.arrow ?? "none";
        const same = content.connections.some((connection) =>
          connection.label === label && connection.arrow === arrow &&
          ((connection.from === from && connection.to === to) ||
            (arrow !== "forward" && connection.from === to && connection.to === from)));
        if (same) throw Error("These nodes already have the same connection.");
        apply({
          kind: "add-connection",
          connection: { id: crypto.randomUUID(), from, to, label, arrow, route: null },
        });
      }
      if (operation.op === "update_connection") {
        const connection = requireConnection(operation.connectionId);
        apply({
          kind: "update-connection",
          connectionId: connection.id,
          ...(operation.label === undefined ? {} : { label: operation.label }),
          ...(operation.arrow === undefined ? {} : { arrow: operation.arrow }),
          ...(operation.flip ? { from: connection.to, to: connection.from } : {}),
        });
      }
      if (operation.op === "remove_connection")
        apply({
          kind: "remove-connection",
          connectionId: requireConnection(operation.connectionId).id,
        });
      if (operation.op === "rename") apply({ kind: "rename", title: operation.title });
    }
    this.placeChanges(content, unplaced, inside, !map.arranged).forEach(apply);
    if (parsed.tidy) {
      if (content.arranged)
        throw Error("The writer arranged this map by hand. Leave existing positions unchanged.");
      const operations = await arrangeMap(content.nodes, content.connections, {
        shape: this.library.shape?.(map.spaceId),
        direction: parsed.direction,
      });
      operations.forEach(apply);
    }
    const latest = this.live(map.id).map;
    this.requireAccess(this.access(latest), agentId);
    this.requireRevision(latest, map.revision);
    if (contentKey(content) === contentKey(before)) return this.describe(latest, true);
    const nodeKey = (node: MapNode) => JSON.stringify([headingKey(node), node.parentId]);
    const previousNodes = new Map(before.nodes.map((node) => [node.id, nodeKey(node)]));
    const previousConnections = new Map(
      before.connections.map((connection) => [connection.id, connectionKey(connection)]),
    );
    const point: MapRestorePoint = {
      id: crypto.randomUUID(),
      agent,
      createdAt: new Date().toISOString(),
      summary: changeSummary(before, content),
      status: "open",
      before,
      after: contentKey(content),
      changes: contentChanges(before, content),
      nodeIds: content.nodes
        .filter((node) => previousNodes.get(node.id) !== nodeKey(node))
        .map((node) => node.id),
      connectionIds: content.connections
        .filter((connection) => previousConnections.get(connection.id) !== connectionKey(connection))
        .map((connection) => connection.id),
    };
    const next = this.changed(latest, content);
    next.restorePoints = [...latest.restorePoints, point].slice(-restorePointLimit);
    await this.record(entry, next);
    return { ...this.describe(entry.map, true), restorePointId: point.id, summary: point.summary };
  }
}
