import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { getVersion, sendableSteps } from "prosemirror-collab";
import { z } from "zod";
import { activity } from "./activity";
import { shareValue } from "./snapshot-sharing";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { inspectInterface, actOnInterface } from "./ui-control";
import { readWindowChrome } from "./window-chrome";
import { documentScroll } from "./document-scroll";
import { parseAsideLink } from "./aside-reference";
import { parseDocumentLink } from "./resources";
import type { AsideReference, Preferences } from "./domain";
import {
  captureAnchor,
  relocateAnchor,
  defaultPreferences,
  asideReferenceSchema,
} from "./domain";
import { documentViewSchema, locationAvailable, spacesSchema } from "./spaces";
import type { DocumentViewState, NavigationLocation, SpaceWindow, SpacesState } from "./spaces";
import { applyMapOperations, mapViewStateSchema } from "./maps";
import type { MapAction, MapNode, MapOperation, MapSnapshot, MapViewState } from "./maps";
import type { DocumentDecision, HostRequest, HostSnapshot } from "./host-protocol";
import type { DocumentHost } from "./session";
import type { Library, LibraryNode } from "./workspace";
import { WindowDocument } from "./window-document";
import { currentSuggestions, pendingSuggestions, reviewSuggestion } from "./suggestions";

export const compactLibraryWidth = 980;

type CommandSurface = "commands" | "project-search" | "agents" | "decisions" | "resources" | "history" | "new-space" | "map-headings" | "map-versions" | "map-trash";

const mapIdentitySchema = z.object({ mapId: z.string().uuid() });

interface WindowMaps {
  activeMapId: string | null;
  map: MapSnapshot | null;
  maps: HostSnapshot["maps"];
  deletedMaps: HostSnapshot["deletedMaps"];
  mapViews: Record<string, MapViewState>;
  mapReaderWidth: number;
  namingMap: { id: string; surface: "library" | "map" } | null;
  history: NavigationLocation[];
}

type WindowLibrary = Omit<Library, "history"> & WindowMaps;

const mapCommands = new Set([
  "map-tidy", "map-rename", "map-add-headings", "select-all",
  "comment", "comment-selection", "comment-document", "selection-comment",
]);

function editText(command: string): boolean {
  const active = document.activeElement;
  const reply = active?.closest(".reference-editor");
  if (reply) {
    reply.dispatchEvent(new CustomEvent("inknb-editor-command", { detail: command }));
    return true;
  }
  if (!active?.closest('input, textarea, [contenteditable="true"]')) return false;
  document.execCommand(command);
  return true;
}

class WindowWorkspace implements DocumentHost {
  private state: WindowLibrary & {
    decisions: DocumentDecision[];
    ready: boolean;
    error: string | null;
    spaceId: string | null;
    spaceTitle: string;
    spaceRegistry: SpacesState | null;
    preferences: Preferences;
    profile: string | null;
    commandSurface: CommandSurface | null;
  } = {
    activeMapId: null,
    map: null,
    maps: [],
    deletedMaps: [],
    mapViews: {},
    mapReaderWidth: 400,
    namingMap: null,
    decisions: [],
    version: 2,
    documents: [],
    collections: [],
    collapsedIds: [],
    activeId: null,
    sidebarOpen: true,
    sidebarWidth: 232,
    asideWidth: 400,
    previewWidth: null,
    history: [],
    historyIndex: -1,
    ready: false,
    error: null,
    spaceId: null,
    spaceTitle: "",
    spaceRegistry: null,
    preferences: defaultPreferences,
    profile: null,
    commandSurface: null,
  };
  readonly sessions = new Map<string, WindowDocument>();
  private mapSnapshot: MapSnapshot | null = null;
  private mapEdits: MapOperation[][] = [];
  private documentViews = new Map<string, DocumentViewState>();
  private readers = new Map<string, number>();

  documentDraft(identity: string, key: string) {
    return this.sessions.get(identity)?.getSnapshot().drafts[key] ?? this.documentViews.get(identity)?.drafts[key] ?? { content: "", images: [] };
  }
  setDocumentDraft(identity: string, key: string, content: string): void {
    const session = this.sessions.get(identity);
    const view = session ? documentViewSchema.parse(session.getSnapshot()) : this.documentViews.get(identity) ?? documentViewSchema.parse({});
    const drafts = { ...view.drafts, [key]: { ...this.documentDraft(identity, key), content } };
    if (session) session.update({ drafts });
    else {
      this.documentViews.set(identity, { ...view, drafts });
      this.update({});
    }
  }

  retain(identity: string): () => void {
    this.readers.set(identity, (this.readers.get(identity) ?? 0) + 1);
    void this.refresh().catch(error => this.fail(error));
    return () => {
      const remaining = this.readers.get(identity)! - 1;
      if (remaining) this.readers.set(identity, remaining);
      else this.readers.delete(identity);
      void this.refresh().catch(error => this.fail(error));
    };
  }
  readonly windowId = getCurrentWindow().label.replace(/^writing-/, "");
  private listeners = new Set<() => void>();
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private receiving = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private navigating = false;
  private navigationFrame: number | null = null;
  private initialized = false;
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get active(): WindowDocument | undefined {
    return this.state.activeId
      ? this.sessions.get(this.state.activeId)
      : undefined;
  }
  get nodes(): LibraryNode[] {
    return [...this.state.collections, ...this.state.documents];
  }
  request = (request: HostRequest): Promise<unknown> =>
    invoke("host_request", { request });

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await getCurrentWindow().listen(
      "inknb-host-changed",
      () => void this.refresh().catch((error) => this.fail(error)),
    );
    await getCurrentWindow().listen(
      "inknb-window-close",
      () => void this.close().catch((error) => this.fail(error)),
    );
    await getCurrentWindow().listen<string>("inknb-quit-error", (event) => {
      document.documentElement.inert = false;
      this.fail(event.payload);
    });
    await getCurrentWindow().onFocusChanged((event) => {
      if (event.payload) void invoke("space_window_focused");
    });
    await getCurrentWindow().onResized(() => this.update({}));
    await getCurrentWindow().onMoved(() => this.update({}));
    await this.refresh();
    await invoke("space_window_ready");
  }

  refresh = (): Promise<void> => {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        const versions = Object.fromEntries(
          [...this.sessions].map(([identity, session]) => [
            identity,
            {
              epoch: session.epochIdentity,
              publication: session.confirmedPublication,
              pending: Boolean(
                session.model && sendableSteps(session.model.state),
              ),
              version: session.model
                ? getVersion(session.model.state)
                : session.version,
            },
          ]),
        );
        const snapshot = (await this.request({
          kind: "snapshot",
          activeId: this.state.activeId,
          mapId: this.state.activeMapId,
          restoring: !this.state.ready,
          readers: [...this.readers.keys()],
          versions,
        })) as HostSnapshot;
        const spaces = spacesSchema.parse(snapshot.spaces);
        const window = spaces.windows.find(
          (window) => window.id === this.windowId,
        );
        const space = spaces.spaces.find(
          (space) => space.id === window?.spaceId,
        );
        if (!window || !space) throw Error("This space window is unavailable.");
        let pendingRecoveryChanged = false;
        this.receiving = true;
        try {
          if (
            this.active?.view &&
            !space.documentIds.includes(this.state.activeId!)
          )
            this.active.update({
              sourceScrollTop: this.scrollTop,
            });
          for (const [identity, exchange] of Object.entries(
            snapshot.documents,
          )) {
            const existing = this.sessions.get(identity);
            if (existing) {
              const pendingSource = existing.getSnapshot().pendingSource;
              existing.receive(exchange);
              pendingRecoveryChanged ||= shareValue(pendingSource, existing.getSnapshot().pendingSource) !== pendingSource;
            } else {
              if (!exchange.reset)
                throw Error("Opening a document requires a full snapshot.");
              const session = new WindowDocument(
                this,
                exchange,
                this.documentViews.get(identity) ?? window.documents[identity] ?? documentViewSchema.parse({}),
                this.windowId,
                this.request,
                this.refresh,
              );
              this.sessions.set(identity, session);
              queueMicrotask(() => session.committed());
              session.subscribe(() => {
                if (!this.receiving) this.update({});
              });
            }
          }
          const layoutMapId = this.state.ready ? this.state.activeMapId : window.activeMapId;
          const activeMapId = layoutMapId && snapshot.maps.some((map) => map.id === layoutMapId) ? layoutMapId : null;
          const mapClosed = Boolean(layoutMapId && !activeMapId);
          const fallbackId = mapClosed ? space.homeId ?? space.documentIds[0] ?? null : window.activeId;
          const desiredActiveId = activeMapId ? null : this.state.ready && space.documentIds.includes(this.state.activeId ?? "")
            ? this.state.activeId
            : fallbackId;
          for (const [identity, session] of this.sessions)
            if (identity !== desiredActiveId && !this.readers.has(identity) && !session.getSnapshot().pendingSource && !sendableSteps(session.model!.state)) {
              this.documentViews.set(identity, { ...documentViewSchema.parse(session.getSnapshot()), scrollTop: this.state.documents.find(entry => entry.id === identity)?.scrollTop ?? session.getSnapshot().sourceScrollTop });
              this.sessions.delete(identity);
              this.refreshAgain = true;
            }
          for (const [identity, view] of Object.entries(window.documents))
            if (!this.documentViews.has(identity)) this.documentViews.set(identity, view);
          for (const identity of this.documentViews.keys())
            if (!space.documentIds.includes(identity) && !this.documentViews.get(identity)?.pendingSource) this.documentViews.delete(identity);
          const documents = snapshot.library.documents.map((entry) => {
            const session = this.sessions.get(entry.id);
            const view = this.state.ready && session
              ? documentViewSchema.parse(session.getSnapshot())
              : this.documentViews.get(entry.id) ?? window.documents[entry.id];
            const scrollTop = this.state.ready
              ? (this.state.documents.find(
                  (candidate) => candidate.id === entry.id,
                )?.scrollTop ?? session?.getSnapshot().sourceScrollTop ?? entry.scrollTop)
              : (window.documents[entry.id]?.scrollTop ?? 0);
            return { ...entry, ...view, scrollTop, open: true };
          });
          const activeId = desiredActiveId;
          if (mapClosed && activeId) this.refreshAgain = true;
          if (snapshot.map?.id === activeMapId) this.mapSnapshot = snapshot.map;
          else {
            if (this.mapSnapshot?.id !== activeMapId) this.mapSnapshot = null;
            if (activeMapId) this.refreshAgain = true;
          }
          const layout = this.state.ready ? this.state : window;
          const reachable = (location: NavigationLocation) =>
            locationAvailable(location, space.documentIds) &&
            (!("mapId" in location) || snapshot.maps.some((map) => map.id === location.mapId));
          const history = layout.history.filter(reachable);
          const historyIndex =
            layout.history
              .slice(0, layout.historyIndex + 1)
              .filter(reachable).length - 1;
          this.state = {
            ...this.state,
            documents,
            decisions: shareValue(this.state.decisions, snapshot.decisions),
            collections: snapshot.library.collections,
            activeId,
            activeMapId,
            map: shareValue(this.state.map, this.projectMap()),
            maps: shareValue(this.state.maps, snapshot.maps),
            deletedMaps: shareValue(this.state.deletedMaps, snapshot.deletedMaps),
            mapViews: this.state.ready ? this.state.mapViews : window.maps,
            mapReaderWidth: layout.mapReaderWidth,
            ready: true,
            error: snapshot.library.error,
            collapsedIds: layout.collapsedIds,
            sidebarOpen: layout.sidebarOpen,
            sidebarWidth: layout.sidebarWidth,
            asideWidth: layout.asideWidth,
            previewWidth: layout.previewWidth,
            history,
            historyIndex,
            spaceId: space.id,
            spaceTitle: space.title,
            spaceRegistry: spaces,
            preferences: shareValue(this.state.preferences, snapshot.preferences),
            profile: snapshot.profile,
          };
          activity.setScope(space.documentIds);
          void activity.refresh().then(() => {
            for (const [documentId, session] of this.sessions) {
              const current = session.getSnapshot();
              if (current.error || current.dirty || current.pendingSource) continue;
              activity.clear(documentId, "error", "The document host did not respond. Your window keeps its pending text.");
            }
          });
          if (snapshot.activityKey !== null)
            activity.update({ open: true, targetKey: snapshot.activityKey });
          for (const listener of this.listeners) listener();
        } finally {
          this.receiving = false;
        }
        if (pendingRecoveryChanged) this.update({});
        const acknowledgements = Object.fromEntries(Object.keys(snapshot.documents).flatMap(identity => {
          const session = this.sessions.get(identity);
          return session?.model ? [[identity, { epoch: session.epochIdentity, version: getVersion(session.model.state) }]] : [];
        }));
        if (Object.keys(acknowledgements).length)
          await this.request({ kind: "acknowledge", versions: acknowledgements });
      } while (this.refreshAgain);
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  };

  update(
    patch: Partial<WindowLibrary> & { ready?: boolean; error?: string | null; commandSurface?: CommandSurface | null },
  ): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
    if (this.receiving || !this.state.ready) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.persist().catch((error) => this.fail(error)),
      150,
    );
  }
  fail(error: unknown): void {
    this.state = { ...this.state, error: String(error) };
    activity.report(this.state.activeId, "error", error);
    for (const listener of this.listeners) listener();
  }
  async persist(): Promise<void> {
    clearTimeout(this.timer);
    const window = getCurrentWindow();
    const scale = await window.scaleFactor();
    const position = await window.outerPosition();
    const size = await window.innerSize();
    const documents = { ...Object.fromEntries(this.documentViews), ...Object.fromEntries(
      [...this.sessions].map(([identity, session]) => {
        const view = documentViewSchema.parse(session.getSnapshot());
        const reader = identity === this.state.activeId
          ? session.view?.dom.closest(".document-body")?.querySelector<HTMLElement>(".aside-reader-scroll")
          : null;
        return [identity, {
          ...view,
          asideReader: { ...view.asideReader, scrollTop: reader?.scrollTop ?? view.asideReader.scrollTop },
          scrollTop:
            session.view && identity === this.state.activeId
              ? this.scrollTop
              : (this.state.documents.find((entry) => entry.id === identity)
                  ?.scrollTop ?? 0),
        }];
      }),
    ) };
    const patch: Partial<SpaceWindow> = {
      activeId: this.state.activeId,
      activeMapId: this.state.activeMapId,
      maps: this.state.mapViews,
      mapReaderWidth: this.state.mapReaderWidth,
      documents,
      collapsedIds: this.state.collapsedIds,
      sidebarOpen: this.state.sidebarOpen,
      sidebarWidth: this.state.sidebarWidth,
      asideWidth: this.state.asideWidth,
      previewWidth: this.state.previewWidth,
      history: this.state.history,
      historyIndex: this.state.historyIndex,
      bounds: {
        left: position.x / scale,
        top: position.y / scale,
        width: size.width / scale,
        height: size.height / scale,
      },
    };
    await this.request({ kind: "window", patch });
  }
  private get scrollTop(): number {
    return Math.max(0, this.active?.view
      ? documentScroll(this.active.surface!.dom).scrollTop
      : (this.active?.getSnapshot().sourceScrollTop ?? 0));
  }
  documentTitle(identity: string): string {
    return (
      this.state.documents.find((entry) => entry.id === identity)?.title ??
      "Untitled"
    );
  }
  readAside(reference: AsideReference) {
    const session = this.sessions.get(reference.documentId);
    const thread = session
      ?.getSnapshot()
      .metadata.threads.find((thread) => thread.id === reference.threadId);
    if (!thread) throw Error("This aside is outside this space.");
    return {
      thread,
      documentId: reference.documentId,
      title: this.documentTitle(reference.documentId),
      pendingSuggestions: pendingSuggestions(session!.getSnapshot().metadata, thread.id).map(proposal => proposal.id),
      references: session!.getSnapshot().asideReferences[thread.id] ?? [],
    };
  }
  openAside(reference: AsideReference): void {
    void this.revealAside(reference).catch(error => this.fail(error));
  }
  private async revealAside(reference: AsideReference): Promise<void> {
    const member = this.state.documents.some(
      (entry) => entry.id === reference.documentId,
    );
    if (!member) {
      void this.request({ kind: "open-aside", reference }).catch((error) =>
        this.fail(error),
      );
      return;
    }
    await this.activate(reference.documentId);
    this.readAside(reference);
    this.active?.revealSource(reference.threadId);
  }
  private projectMap(): MapSnapshot | null {
    const map = this.mapSnapshot;
    if (!map || !this.mapEdits.length) return map;
    return {
      ...map,
      ...applyMapOperations(map, this.mapEdits.flat(), (node: MapNode) => ({
        ...node,
        status: "attached",
        summary: "",
        parentTitle: null,
        occurrence: null,
        deletionId: null,
        matches: [],
      })),
    };
  }
  mapView(mapId: string): MapViewState {
    return this.state.mapViews[mapId] ?? mapViewStateSchema.parse({});
  }
  rememberMapView(mapId: string, patch: Partial<MapViewState>): void {
    this.state = {
      ...this.state,
      mapViews: { ...this.state.mapViews, [mapId]: { ...this.mapView(mapId), ...patch } },
    };
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.persist().catch((error) => this.fail(error)),
      400,
    );
  }
  async editMap(operations: MapOperation[]): Promise<void> {
    const mapId = this.state.activeMapId;
    if (!mapId || !operations.length) return;
    this.mapEdits = [...this.mapEdits, operations];
    this.update({ map: this.projectMap() });
    try {
      await this.request({ kind: "map", mapId, action: { kind: "edit", operations } });
      await this.refresh();
    } finally {
      this.mapEdits = this.mapEdits.filter((edit) => edit !== operations);
      this.update({ map: this.projectMap() });
    }
  }
  async removeAgentChange(mapId: string, pointId: string): Promise<number> {
    const { kept } = z
      .object({ kept: z.number().int().nonnegative() })
      .parse(await this.request({ kind: "map", mapId, action: { kind: "revert-point", pointId } }));
    await this.refresh();
    return kept;
  }
  async mapAction(mapId: string, action: MapAction): Promise<string> {
    const result = mapIdentitySchema.parse(
      await this.request({ kind: "map", mapId, action }),
    );
    await this.refresh();
    return result.mapId;
  }
  async newMap(
    headings: { documentId: string; headingId: string }[] = [],
    title = "Untitled map",
  ): Promise<string> {
    const { mapId } = mapIdentitySchema.parse(
      await this.request({ kind: "map-create", title, nodes: [], connections: [] }),
    );
    if (headings.length)
      await this.request({ kind: "map", mapId, action: { kind: "add-headings", headings } });
    await this.refresh();
    await this.openMap(mapId);
    this.update({ namingMap: { id: mapId, surface: "map" } });
    return mapId;
  }
  async openMap(mapId: string): Promise<void> {
    if (!this.state.maps.some((map) => map.id === mapId))
      throw Error("This map is outside this space.");
    if (this.state.activeMapId === mapId) return;
    this.beforeNavigation();
    this.mapSnapshot = null;
    this.mapEdits = [];
    this.update({ activeMapId: mapId, activeId: null, map: null, namingMap: null });
    await this.refresh();
    if (this.state.activeMapId === mapId) this.afterNavigation();
  }
  async deleteMap(mapId: string): Promise<void> {
    await this.mapAction(mapId, { kind: "delete" });
  }
  async duplicateMap(mapId: string): Promise<void> {
    await this.openMap(await this.mapAction(mapId, { kind: "duplicate" }));
  }
  async renameMap(mapId: string, title: string): Promise<void> {
    if (title.trim())
      await this.mapAction(mapId, {
        kind: "edit",
        operations: [{ kind: "rename", title: title.trim() }],
      });
  }
  async newDocument(): Promise<void> {
    const result = z.object({ documentId: z.string().uuid() }).parse(
      await this.request({
        kind: "library",
        method: "document_create",
        parameters: { title: "Untitled" },
      }),
    );
    await this.refresh();
    await this.activate(result.documentId);
  }
  async openDocument(path?: string): Promise<void> {
    const documentId = path ? parseDocumentLink(path) : null;
    if (documentId) {
      await this.request({ kind: "open-document", documentId });
      return;
    }
    const reference = path ? parseAsideLink(path) : null;
    if (reference) {
      this.openAside(reference);
      return;
    }
    const selected =
      path ??
      (await open({
        multiple: false,
        directory: false,
        filters: [
          {
            name: "Writing",
            extensions: ["md", "markdown", "html", "htm", "tex", "txt"],
          },
        ],
      }));
    if (typeof selected !== "string") return;
    const result = z
      .object({ documentId: z.string().uuid() })
      .passthrough()
      .parse(
        await this.request({
          kind: "library",
          method: "document_open",
          parameters: { path: selected },
        }),
      );
    await this.refresh();
    await this.activate(result.documentId);
  }
  async flush(): Promise<void> {
    for (const session of this.sessions.values()) await session.flush();
    await this.persist();
  }
  async close(): Promise<void> {
    document.documentElement.inert = true;
    try {
      await this.flush();
      await this.request({ kind: "close-window" });
      await getCurrentWindow().destroy();
    } catch (error) {
      document.documentElement.inert = false;
      throw error;
    }
  }
  async command(command: string): Promise<void> {
    if (command === "commands" || command === "project-search" || command === "agents" || command === "decisions" || command === "resources" || command === "history" || command === "new-space" || command === "map-trash" || (this.state.activeMapId && (command === "map-headings" || command === "map-versions"))) {
      activity.update({ open: false });
      this.update({ commandSurface: command });
      return;
    }
    if (command === "map-new") {
      await this.newMap();
      return;
    }
    const mapId = this.state.activeMapId;
    if (mapId) {
      if (command === "undo" || command === "redo") {
        if (!editText(command)) await this.mapAction(mapId, { kind: command });
        return;
      }
      if (command === "map-delete") return this.deleteMap(mapId);
      if (command === "map-duplicate") return this.duplicateMap(mapId);
      if (command === "map-rename") {
        this.update({ namingMap: { id: mapId, surface: "map" } });
        return;
      }
      if (
        mapCommands.has(command) &&
        !window.dispatchEvent(new CustomEvent("inknb-map-command", { detail: command, cancelable: true }))
      )
        return;
    }
    if (command.startsWith("map-")) return;
    const session = this.active;
    const state = session?.getSnapshot();
    if (session && state) {
      if (command === "outline") {
        session.update({ outlineOpen: !(state.outlineOpen ?? state.preferences.document_outline) });
        return;
      }
      if (command === "asides") {
        session.update({ asidesOpen: !state.asidesOpen, focus: false });
        return;
      }
      if (command === "page") {
        session.update({ pageVisible: !state.pageVisible });
        return;
      }
      if (command === "review") {
        const proposals = currentSuggestions(state);
        const proposal = proposals.find(proposal => proposal.id === state.reviewProposalId) ?? proposals[0];
        if (proposal) reviewSuggestion(proposal.id, session);
        return;
      }
    }
    if (["text-larger", "text-smaller", "text-reset"].includes(command)) {
      if (!window.dispatchEvent(new CustomEvent("inknb-zoom-command", { detail: command, cancelable: true }))) return;
      const change = command === "text-larger" ? "increase" : command === "text-smaller" ? "decrease" : "reset";
      await invoke("configuration_font_size", { change });
      return;
    }
    if (command === "activity") {
      this.update({ commandSurface: null });
      activity.update({ open: true });
      return;
    }
    if (command === "back") {
      await this.navigate(-1);
      return;
    }
    if (command === "forward") {
      await this.navigate(1);
      return;
    }
    if (command === "sidebar") {
      const open = !this.state.sidebarOpen || Boolean(this.active?.getSnapshot().focus);
      if (open) this.active?.update({ focus: false });
      this.update({ sidebarOpen: open });
      return;
    }
    if (["cut", "copy", "paste", "select-all"].includes(command)) {
      await invoke("editing_action", { action: command });
      return;
    }
    if (command === "export-pdf") {
      if (this.active) window.dispatchEvent(new Event("inknb-export-pdf"));
      return;
    }
    if (command === "window-close") return this.close();
    if (command === "new") return this.newDocument();
    if (command === "open") return this.openDocument();
    if (command === "close") {
      await this.persist();
      for (const session of this.sessions.values()) await session.flush();
      await invoke("request_quit");
      return;
    }
    await this.active?.command(command);
  }
  async control(method: string, parameters: unknown): Promise<unknown> {
    if (method === "window_flush") {
      const request = z
        .object({ closing: z.boolean().default(false) })
        .strict()
        .parse(parameters);
      if (request.closing) document.documentElement.inert = true;
      try {
        await this.flush();
        return { flushed: true };
      } catch (error) {
        document.documentElement.inert = false;
        throw error;
      }
    }
    const values = z.record(z.string(), z.unknown()).parse(parameters);
    if (method === "aside_open") {
      await this.revealAside(asideReferenceSchema.parse(parameters));
      return { opened: true };
    }
    if (method === "window_resize") {
      const size = z
        .object({
          width: z.number().int().min(700).max(2400),
          height: z.number().int().min(480).max(1800),
        })
        .strict()
        .parse(parameters);
      await getCurrentWindow().setSize(
        new LogicalSize(size.width, size.height),
      );
      return size;
    }
    if (method === "ui_inspect")
      return {
        documentId: this.state.activeId,
        windowId: this.windowId,
        ...(await inspectInterface()),
      };
    if (method === "ui_action") {
      if (values.documentId !== this.state.activeId)
        throw Error("The active document changed. Inspect this window again.");
      return actOnInterface(parameters);
    }
    if (method === "ui_state" && !this.active)
      return {
        build: __INKNB_BUILD__,
        windowId: this.windowId,
        spaceId: this.state.spaceId,
        spaceTitle: this.state.spaceTitle,
        documentId: null,
        revision: null,
        capturedAt: new Date().toISOString(),
        windowChrome: await readWindowChrome(),
        theme: document.documentElement.dataset.theme,
        preferences: this.state.preferences,
        profile: this.state.profile,
        viewport: {
          width: innerWidth,
          height: innerHeight,
          scale: devicePixelRatio,
        },
        dialogs: [...document.querySelectorAll('[role="dialog"]')].map(
          (dialog) => dialog.getAttribute("aria-label"),
        ),
        library: this.state,
        activity: activity.getSnapshot(),
      };

    if (method === "library_list") return this.state;
    if (method === "document_activate") {
      await this.activate(z.string().uuid().parse(values.documentId));
      return { documentId: values.documentId };
    }
    if (method === "page_open") {
      const documentId = z.string().uuid().parse(values.documentId);
      await this.activate(documentId);
      if (!this.active?.getSnapshot().metadata.page) throw Error("This document has no published page.");
      this.active.update({ pageVisible: true });
      return { documentId, opened: true };
    }
    const identity =
      z.string().uuid().optional().parse(values.documentId) ??
      this.state.activeId;
    const session = identity ? this.sessions.get(identity) : null;
    if (!session) throw Error("This document is outside this space.");
    if (
      ["ui_state", "ui_inspect", "ui_action", "editor_select"].includes(
        method,
      ) &&
      session !== this.active
    )
      throw Error("Activate this document before acting on its interface.");
    if (method === "document_read" || method === "requests_list")
      return session.control(method, {});
    if (method === "editor_select" && this.navigationFrame !== null) {
      cancelAnimationFrame(this.navigationFrame);
      this.navigationFrame = null;
    }
    const result = await session.control(method, parameters);
    if (method === "ui_state")
      return {
        ...z.object({}).passthrough().parse(result),
        windowId: this.windowId,
        spaceId: this.state.spaceId,
        spaceTitle: this.state.spaceTitle,
        library: this.state,
        activity: activity.getSnapshot(),
      };
    return result;
  }
  async activate(identity: string): Promise<void> {
    if (!this.state.documents.some((entry) => entry.id === identity))
      throw Error("This document is outside this space.");
    if (this.state.activeId === identity && this.sessions.has(identity)) return;
    this.beforeNavigation();
    const ancestors = new Set<string>();
    let parentId = this.state.documents.find(
      (entry) => entry.id === identity,
    )?.parentId;
    while (parentId) {
      ancestors.add(parentId);
      parentId = this.nodes.find((node) => node.id === parentId)?.parentId;
    }
    this.update({
      collapsedIds: this.state.collapsedIds.filter(
        (nodeId) => !ancestors.has(nodeId),
      ),
      activeId: identity,
      activeMapId: null,
      map: null,
      documents: this.state.documents.map((entry) =>
        entry.id === identity ? { ...entry, open: true } : entry,
      ),
    });
    await this.refresh();
    if (this.state.activeId !== identity) return;
    this.afterNavigation();
    const scrollTop =
      this.state.documents.find((entry) => entry.id === identity)?.scrollTop ??
      0;
    if (this.navigationFrame !== null) cancelAnimationFrame(this.navigationFrame);
    this.navigationFrame = requestAnimationFrame(() => {
      this.navigationFrame = null;
      if (this.state.activeId !== identity) return;
      const surface = this.sessions.get(identity)?.surface;
      surface?.requestMeasure();
      surface &&
        documentScroll(surface.dom).scrollTo({
          top: scrollTop,
          behavior: "instant",
        });
    });
  }
  private recordLocation(location: NavigationLocation): void {
    const index = Math.max(0, this.state.historyIndex);
    const history = [...this.state.history];
    history[index] = location;
    this.update({ history, historyIndex: index });
  }
  beforeNavigation(): void {
    if (this.navigating) return;
    const mapId = this.state.activeMapId;
    if (mapId) {
      this.recordLocation({ mapId, view: this.mapView(mapId) });
      return;
    }
    if (!this.active) return;
    const state = this.active.getSnapshot();
    const scrollTop = this.scrollTop;
    this.active.update({ sourceScrollTop: scrollTop });
    this.documentViews.set(state.metadata.documentId, { ...documentViewSchema.parse(this.active.getSnapshot()), scrollTop });
    this.update({
      documents: this.state.documents.map((entry) =>
        entry.id === state.metadata.documentId
          ? { ...entry, scrollTop }
          : entry,
      ),
    });
    this.recordLocation({
      documentId: state.metadata.documentId,
      anchor: captureAnchor(state.text, state.selection),
      threadId: state.activeThread,
      composer: state.composer,
      scrollTop,
    });
  }
  afterNavigation(): void {
    if (this.navigating) return;
    const mapId = this.state.activeMapId;
    if (mapId) {
      const previous = this.state.history[this.state.historyIndex];
      if (previous && "mapId" in previous && previous.mapId === mapId) return;
      this.update({
        history: [
          ...this.state.history.slice(0, this.state.historyIndex + 1),
          { mapId, view: this.mapView(mapId) },
        ],
        historyIndex: this.state.historyIndex + 1,
      });
      return;
    }
    if (!this.active) return;
    const state = this.active.getSnapshot();
    const location = {
      documentId: state.metadata.documentId,
      anchor: captureAnchor(state.text, state.selection),
      threadId: state.activeThread,
      composer: state.composer,
      scrollTop: this.scrollTop,
    };
    const previous = this.state.history[this.state.historyIndex];
    if (
      previous &&
      !("mapId" in previous) &&
      previous.documentId === location.documentId &&
      previous.threadId === location.threadId &&
      previous.anchor.from === location.anchor.from &&
      previous.anchor.to === location.anchor.to
    )
      return;
    this.update({
      history: [
        ...this.state.history.slice(0, this.state.historyIndex + 1),
        location,
      ],
      historyIndex: this.state.historyIndex + 1,
    });
  }
  async navigate(direction: -1 | 1): Promise<void> {
    const index = this.state.historyIndex + direction;
    const location = this.state.history[index];
    if (!location) return;
    this.beforeNavigation();
    this.navigating = true;
    if ("mapId" in location) {
      try {
        if (this.state.activeMapId !== location.mapId)
          this.rememberMapView(location.mapId, location.view);
        await this.openMap(location.mapId);
        this.update({ historyIndex: index });
      } finally { this.navigating = false; }
      return;
    }
    try { await this.activate(location.documentId); }
    finally { this.navigating = false; }
    const session = this.sessions.get(location.documentId);
    if (!session || this.state.activeId !== location.documentId) return;
    this.navigating = true;
    const state = session.getSnapshot();
    const anchor = relocateAnchor(state.text, location.anchor);
    const selection =
      anchor.status === "detached"
        ? {
            from: Math.min(location.anchor.from, state.text.length),
            to: Math.min(location.anchor.to, state.text.length),
          }
        : anchor;
    session.update({ selection, sourceScrollTop: location.scrollTop });
    session.selectThread(location.threadId);
    session.update({
      composer:
        location.composer &&
        Boolean(
          state.composerAnchor ||
          state.drafts.new?.content ||
          state.drafts.new?.images.length,
        ),
    });
    session.view?.selectSource(selection.from, selection.to, false);
    this.update({ historyIndex: index });
    this.navigating = false;
    if (this.navigationFrame !== null) cancelAnimationFrame(this.navigationFrame);
    this.navigationFrame = requestAnimationFrame(() => {
      this.navigationFrame = null;
      if (this.active !== session) return;
      session.surface?.requestMeasure();
      session.view &&
        documentScroll(session.surface!.dom).scrollTo({
          top: location.scrollTop,
          behavior: "instant",
        });
    });
    session.restoreFocus();
  }
  async reveal(identity: string, from: number, to: number): Promise<void> {
    this.beforeNavigation();
    this.navigating = true;
    try { await this.activate(identity); }
    finally { this.navigating = false; }
    if (this.state.activeId !== identity) return;
    this.navigating = true;
    if (this.navigationFrame !== null) {
      cancelAnimationFrame(this.navigationFrame);
      this.navigationFrame = null;
    }
    const session = this.sessions.get(identity)!;
    const selection = {
      from,
      to: Math.min(to, session.getSnapshot().text.length),
    };
    session.view?.selectSource(selection.from, selection.to, false);
    session.update({ selection });
    session.surface?.scrollToSource(selection.from);
    this.navigating = false;
    this.afterNavigation();
    requestAnimationFrame(() => session.surface?.focus());
  }
  validateParent(
    identity: string | null,
    parentId: string | null,
    newFolder = false,
  ): void {
    const folders = new Map(
      this.state.collections.map((node) => [node.id, node]),
    );
    const visited = new Set(identity ? [identity] : []);
    let parentDepth = 0;
    let ancestor = parentId;
    while (ancestor) {
      if (visited.has(ancestor))
        throw Error("A writing or group cannot contain itself.");
      visited.add(ancestor);
      const node = folders.get(ancestor);
      if (!node) throw Error("Only folders can contain documents or folders.");
      parentDepth += 1;
      ancestor = node.parentId;
    }
    let subtreeDepth = newFolder || (identity && folders.has(identity)) ? 1 : 0;
    if (identity && folders.has(identity))
      for (const folder of folders.values()) {
        let depth = 1;
        let parent = folder.parentId;
        while (parent) {
          if (parent === identity) {
            subtreeDepth = Math.max(subtreeDepth, depth + 1);
            break;
          }
          depth += 1;
          parent = folders.get(parent)!.parentId;
        }
      }
    const limit = this.state.preferences.library_depth;
    if (limit >= 0 && parentDepth + subtreeDepth > limit)
      throw Error(`This organization exceeds library_depth = ${limit}.`);
  }
  rename(identity: string, title: string): void {
    if (title.trim())
      void this.request({
        kind: "library",
        method: this.state.collections.some((folder) => folder.id === identity)
          ? "collection_update"
          : "library_update",
        parameters: this.state.collections.some(
          (folder) => folder.id === identity,
        )
          ? { collectionId: identity, title }
          : { documentId: identity, title },
      })
        .then(() => this.refresh())
        .catch((error) => this.fail(error));
  }
  pin(identity: string, pinned: boolean): void {
    void this.request({ kind: "pin", documentId: identity, pinned })
      .then(() => this.refresh())
      .catch((error) => this.fail(error));
  }
  organize(identity: string, parentId: string | null, beforeId?: string): void {
    this.validateParent(identity, parentId);
    void this.request({
      kind: "library",
      method: "library_organize",
      parameters: {
        itemId: identity,
        parentId,
        ...(beforeId ? { beforeId } : {}),
      },
    })
      .then(() => this.refresh())
      .catch((error) => this.fail(error));
  }
  reorder(
    identity: string,
    targetId: string,
    position: "before" | "after",
  ): void {
    void this.request({
      kind: "library",
      method: "library_reorder",
      parameters: { documentId: identity, targetId, position },
    })
      .then(() => this.refresh())
      .catch((error) => this.fail(error));
  }
  publishPreview(): void {}
  async detachPreview(identity: string): Promise<void> {
    await this.request({
      kind: "document",
      documentId: identity,
      method: "preview_open",
      parameters: {},
    });
  }
  async dockPreview(): Promise<void> {
    await this.closePreview();
  }
  async closePreview(): Promise<void> {
    if (this.state.activeId)
      await this.request({
        kind: "document",
        documentId: this.state.activeId,
        method: "preview_close",
        parameters: {},
      });
  }
}
export const workspace = new WindowWorkspace();
