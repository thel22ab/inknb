import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import { FileSymlink, MessageSquarePlus, X } from "lucide-react";
import { asideVisible } from "./aside-state";
import { Composer } from "./Asides";
import IconButton from "./IconButton";
import MapSection, { commentOnRange, sectionRange } from "./MapSection";
import type { SectionRange } from "./MapSection";
import { headingKey, nodeTitle } from "./maps";
import type { MapDocumentHeadings, MapOperation, MapSnapshot, ResolvedMapNode } from "./maps";
import { textSimilarity } from "./native-identity";
import { sourcePosition } from "./native-source";
import { shortcutTooltip } from "./shortcuts";
import { currentSuggestions, reviewSuggestion } from "./suggestions";
import { SessionContext } from "./use-session";
import { useAutoHideScrollbar } from "./use-auto-hide-scrollbar";
import type { WindowDocument } from "./window-document";
import { workspace } from "./window-workspace";

function report(operation: Promise<unknown>) {
  void operation.catch((error) => workspace.fail(error));
}

export async function openNodeDocument(node: ResolvedMapNode): Promise<void> {
  if (node.status === "trash" || node.status === "outside")
    throw Error("This document is not in this Space. Restore it before opening it.");
  const release = workspace.retain(node.documentId);
  try {
    await workspace.refresh();
    const model = workspace.sessions.get(node.documentId)?.model;
    const range = model && sectionRange(model.state.doc, node.headingId);
    if (!model || !range) {
      await workspace.activate(node.documentId);
      return;
    }
    const from = sourcePosition(model.projection, range.from + 1);
    await workspace.reveal(node.documentId, from, from);
  } finally {
    release();
  }
}

function useRetainedDocument(documentId: string): WindowDocument | undefined {
  useEffect(() => workspace.retain(documentId), [documentId]);
  useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  return workspace.sessions.get(documentId);
}

function SectionReader({
  session,
  node,
  children,
}: {
  session: WindowDocument;
  node: ResolvedMapNode;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const selection = useRef<SectionRange | null>(null);
  useAutoHideScrollbar(scroll);
  const document = session.model?.state.doc;
  const range = useMemo(
    () => (document ? sectionRange(document, node.headingId) : null),
    [document, node.headingId],
  );
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    selection.current = null;
  }, [node.id]);
  useEffect(() => {
    if (!range) return;
    const command = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (!detail.startsWith("comment") && detail !== "selection-comment") return;
      event.preventDefault();
      const whole = detail === "comment-document" || (detail === "comment" && !selection.current);
      const target = whole ? { from: range.from + 1, to: range.to } : selection.current;
      if (target) commentOnRange(session, target);
      composer.current?.querySelector<HTMLElement>(".reference-editor")?.focus();
    };
    window.addEventListener("inknb-map-command", command);
    return () => window.removeEventListener("inknb-map-command", command);
  }, [session, range]);
  if (!range || !session.model) return <p className="map-reader-note">Opening section…</p>;
  const projection = session.model.projection;
  const from = sourcePosition(projection, range.from);
  const to = sourcePosition(projection, range.to, -1);
  const overlaps = (passage: { from: number; to: number }) =>
    passage.from <= to && passage.to >= from;
  const asides = state.metadata.threads.filter(
    (thread) =>
      !thread.resolved &&
      asideVisible(state, thread) &&
      thread.anchor &&
      thread.anchor.status !== "detached" &&
      overlaps(thread.anchor),
  );
  const suggestions = currentSuggestions(state).filter((proposal) => overlaps(proposal));
  const suggestionThreads = new Set(suggestions.map((proposal) => proposal.threadId));
  const discussions = asides.filter((thread) => !suggestionThreads.has(thread.id));
  const counts = [
    ...(discussions.length
      ? [`${discussions.length} aside${discussions.length === 1 ? "" : "s"}`]
      : []),
    ...(suggestions.length
      ? [`${suggestions.length} suggestion${suggestions.length === 1 ? "" : "s"}`]
      : []),
  ].join(" · ");
  const openDiscussion = async () => {
    if (discussions.length) {
      workspace.openAside({ documentId: node.documentId, threadId: discussions[0].id });
      return;
    }
    await openNodeDocument(node);
    const active = workspace.active;
    if (active) reviewSuggestion(suggestions[0].id, active);
  };
  return (
    <SessionContext value={session}>
      <div className="map-reader-actions">
        <Button
          className="text-button"
          data-inknb-control="map.reader.comment"
          onPress={() => {
            commentOnRange(session, { from: range.from + 1, to: range.to });
            requestAnimationFrame(() =>
              composer.current?.querySelector<HTMLElement>(".reference-editor")?.focus(),
            );
          }}
        >
          <MessageSquarePlus size={14} strokeWidth={1.6} aria-hidden="true" />
          Comment on section
        </Button>
        {counts && (
          <Button
            className="text-button map-reader-count"
            aria-label={`${counts}. Open in document`}
            data-inknb-control="map.reader.asides"
            onPress={() => report(openDiscussion())}
          >
            {counts}
          </Button>
        )}
      </div>
      <div
        className="map-reader-scroll"
        ref={scroll}
        data-inknb-scroll="true"
        data-inknb-control="map.reader.body"
      >
        <MapSection
          session={session}
          state={state}
          range={range}
          label={nodeTitle(node)}
          onSelection={(next) => {
            selection.current = next;
          }}
        />
        {children}
      </div>
      {state.composer && (
        <div className="map-reader-composer" ref={composer}>
          <div className="new-aside margin-note" data-aside-id="new" data-expanded="true">
            <Composer key={node.documentId} />
          </div>
        </div>
      )}
    </SessionContext>
  );
}

function AttachedReader({ node, children }: { node: ResolvedMapNode; children: ReactNode }) {
  const session = useRetainedDocument(node.documentId);
  return session?.getSnapshot().ready ? (
    <SectionReader key={session.getSnapshot().epoch} session={session} node={node}>
      {children}
    </SectionReader>
  ) : (
    <p className="map-reader-note" role="status">
      Opening section…
    </p>
  );
}

function DetachedReader({
  map,
  node,
  onEdit,
  onChoose,
}: {
  map: MapSnapshot;
  node: ResolvedMapNode;
  onEdit: (operations: MapOperation[]) => void;
  onChoose: () => void;
}) {
  const [documents, setDocuments] = useState<MapDocumentHeadings[] | null>(null);
  useEffect(() => {
    let current = true;
    setDocuments(null);
    workspace
      .request({ kind: "map-headings" })
      .then((result) => {
        if (current) setDocuments(result as MapDocumentHeadings[]);
      })
      .catch((error) => workspace.fail(error));
    return () => {
      current = false;
    };
  }, [node.id, map.revision]);
  const used = new Set(map.nodes.map(headingKey));
  const candidates = (documents ?? [])
    .flatMap((document) =>
      document.headings
        .filter(
          (heading) =>
            !used.has(headingKey({ documentId: document.documentId, headingId: heading.identity })),
        )
        .map((heading) => ({
          document,
          heading,
          score:
            textSimilarity(heading.title, node.title) +
            (document.documentId === node.documentId ? 0.25 : 0) +
            (heading.level === node.level ? 0.1 : 0),
        })),
    )
    .filter((candidate) => candidate.score >= 0.3)
    .sort((first, second) => second.score - first.score)
    .slice(0, 3);
  return (
    <div className="map-reader-recovery">
      <p>
        This heading is no longer in {node.documentTitle}. Its position and connections are kept on
        the map.
      </p>
      {candidates.length > 0 && (
        <>
          <h3>Possible matches</h3>
          <ul>
            {candidates.map(({ document, heading }) => (
              <li key={`${document.documentId}:${heading.identity}`}>
                <span>
                  <span>{nodeTitle(heading)}</span>
                  <small>{document.title}</small>
                </span>
                <Button
                  className="text-button"
                  aria-label={`Attach ${nodeTitle(heading)}`}
                  onPress={() =>
                    onEdit([
                      {
                        kind: "attach-node",
                        nodeId: node.id,
                        documentId: document.documentId,
                        headingId: heading.identity,
                        title: heading.title,
                        level: heading.level,
                        documentTitle: document.title,
                      },
                    ])
                  }
                >
                  Attach
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="map-reader-recovery-actions">
        <Button className="text-button" onPress={onChoose}>
          Choose another heading…
        </Button>
        <Button
          className="text-button"
          onPress={() => onEdit([{ kind: "remove-node", nodeId: node.id }])}
        >
          Remove from map
        </Button>
      </div>
    </div>
  );
}

function UnavailableReader({
  node,
  onEdit,
}: {
  node: ResolvedMapNode;
  onEdit: (operations: MapOperation[]) => void;
}) {
  const deletionId = node.deletionId;
  return (
    <div className="map-reader-recovery">
      <p>
        {node.status === "trash"
          ? `${node.documentTitle} is in Trash.`
          : `${node.documentTitle} is no longer in this Space.`}{" "}
        Its position and connections are kept on the map.
      </p>
      <div className="map-reader-recovery-actions">
        <Button
          className="text-button"
          onPress={() =>
            report(
              workspace
                .request(
                  deletionId
                    ? { kind: "restore-document", documentId: node.documentId, deletionId }
                    : { kind: "space-document", documentId: node.documentId },
                )
                .then(() => workspace.refresh()),
            )
          }
        >
          {deletionId ? "Restore document" : "Add back to Space"}
        </Button>
        <Button
          className="text-button"
          onPress={() => onEdit([{ kind: "remove-node", nodeId: node.id }])}
        >
          Remove from map
        </Button>
      </div>
    </div>
  );
}

export default function MapReader({
  map,
  node,
  onClose,
  onEdit,
  onSelectNode,
  onChooseHeading,
}: {
  map: MapSnapshot;
  node: ResolvedMapNode;
  onClose: () => void;
  onEdit: (operations: MapOperation[]) => void;
  onSelectNode: (nodeId: string) => void;
  onChooseHeading: () => void;
}) {
  const preferences = workspace.getSnapshot().preferences;
  const nodes = new Map(map.nodes.map((candidate) => [candidate.id, candidate]));
  const neighbours = map.connections.flatMap((connection) => {
    const identity =
      connection.from === node.id
        ? connection.to
        : connection.to === node.id
          ? connection.from
          : null;
    const neighbour = identity ? nodes.get(identity) : undefined;
    return neighbour ? [{ connection, neighbour }] : [];
  });
  const connected = neighbours.length > 0 && (
    <section className="map-reader-connected" aria-label="Connected on this map">
      <h3>Connected on this map</h3>
      <div>
        {neighbours.map(({ connection, neighbour }) => (
          <Button
            key={connection.id}
            className="map-chip"
            data-inknb-control={`map.connected:${connection.id}`}
            onPress={() => onSelectNode(neighbour.id)}
          >
            <span>{nodeTitle(neighbour)}</span>
            {connection.label && <small>{connection.label}</small>}
          </Button>
        ))}
      </div>
    </section>
  );
  return (
    <>
      <header className="map-reader-heading" data-tauri-drag-region>
        <div>
          <small>{node.documentTitle}</small>
          <h2>{nodeTitle(node)}</h2>
        </div>
        {(node.status === "attached" || node.status === "detached") && (
          <IconButton
            icon={FileSymlink}
            label={shortcutTooltip("Open in document", "map.open-document", preferences)}
            agentControl="map.reader.document"
            tooltipPlacement="bottom"
            onPress={() => report(openNodeDocument(node))}
          />
        )}
        <IconButton
          icon={X}
          label="Close reader"
          agentControl="map.reader.close"
          tooltipPlacement="bottom"
          onPress={onClose}
        />
      </header>
      {node.status === "attached" ? (
        <AttachedReader node={node}>{connected}</AttachedReader>
      ) : (
        <div className="map-reader-scroll">
          {node.status === "detached" ? (
            <DetachedReader map={map} node={node} onEdit={onEdit} onChoose={onChooseHeading} />
          ) : (
            <UnavailableReader node={node} onEdit={onEdit} />
          )}
          {connected}
        </div>
      )}
    </>
  );
}
