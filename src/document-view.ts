import { Selection } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import { Decoration } from "prosemirror-view";
import type { DecorationAttrs, NodeView } from "prosemirror-view";
import type { Node as DocumentNode } from "prosemirror-model";
import { TableView } from "prosemirror-tables";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { MessageSquarePlus } from "lucide-react";
import IconButton from "./IconButton";
import { asideVisible, asideExpanded } from "./aside-state";
import { InlineSuggestion } from "./DocumentReview";
import TableSuggestion from "./TableSuggestion";
import type { TableSuggestionReview } from "./table-suggestions";
import type { NativeDocumentModel } from "./native-model";
import { documentPosition } from "./native-source";
import { suggestionMarkers } from "./suggestion-markers";
import { currentSuggestions, visibleSuggestions } from "./suggestions";
import { SessionContext } from "./use-session";
import type { WindowDocument } from "./window-document";

export interface DocumentDecorationContext {
  state: EditorState;
  session: WindowDocument;
  model: NativeDocumentModel;
  tableReview: TableSuggestionReview;
  findRanges: { from: number; to: number }[];
  focusedAside: string | null;
  activeAnnotationDraft: string | null;
  keyboardFocus: boolean;
  section?: { from: number; to: number };
  onReview?: (proposalId: string) => void;
}

function suggestionWidget(position: number, identity: string, session: WindowDocument, table: TableSuggestionReview | null, onReview?: (proposalId: string) => void): Decoration {
  return Decoration.widget(position, () => {
    const element = window.document.createElement("div");
    element.className = table ? "native-table table-suggestion-host" : "inline-suggestion-host";
    element.dataset.suggestionHost = identity;
    element.contentEditable = "false";
    const root = createRoot(element);
    const content = table
      ? createElement(TableSuggestion, { identity, review: table, onReview })
      : createElement(InlineSuggestion, { identity, onReview });
    root.render(createElement(SessionContext, { value: session }, content));
    element.addEventListener("inknb-inline-destroy", () => queueMicrotask(() => root.unmount()), { once: true });
    return element;
  }, {
    key: `${table ? "table" : "suggestion"}:${identity}`,
    side: -1,
    ignoreSelection: true,
    stopEvent: () => true,
    destroy: element => element.dispatchEvent(new Event("inknb-inline-destroy")),
  });
}

function passageDecorations(
  document: DocumentNode,
  from: number,
  to: number,
  attributes: DecorationAttrs,
): Decoration[] {
  const decorations: Decoration[] = [];
  let cursor = from;
  document.nodesBetween(from, to, (node, position) => {
    if (node.type.spec.tableRole !== "table") return;
    const start = Selection.findFrom(document.resolve(position + 1), 1, true);
    const end = Selection.findFrom(
      document.resolve(position + node.nodeSize - 1),
      -1,
      true,
    );
    if (!start || !end || from > start.from || to < end.to) return;
    if (cursor < position)
      decorations.push(Decoration.inline(cursor, position, attributes));
    decorations.push(
      Decoration.node(position, position + node.nodeSize, {
        ...attributes,
        class: `${attributes.class ?? ""} aside-object-anchor`,
      }),
    );
    cursor = position + node.nodeSize;
    return false;
  });
  if (cursor < to) decorations.push(Decoration.inline(cursor, to, attributes));
  return decorations;
}

export function documentDecorations({
  state,
  session,
  model,
  tableReview,
  findRanges,
  focusedAside,
  activeAnnotationDraft,
  keyboardFocus,
  section,
  onReview,
}: DocumentDecorationContext): Decoration[] {
  const current = session.getWorkingSnapshot();
  const { anchors, projection } = model;
  const ranges: Decoration[] = findRanges.map((range) =>
    Decoration.inline(range.from, range.to, {
      class: "native-search-match",
    }),
  );
  state.doc.descendants((node, position, parent) => {
    if (
      state.doc.attrs.format !== "text" &&
      node.isText &&
      !parent?.type.spec.code
    )
      for (const match of node.text!.matchAll(
        /[ \t]*(?:\r\n?|\n)[ \t]*/g,
      ))
        ranges.push(
          Decoration.inline(
            position + match.index,
            position + match.index + match[0].length,
            { class: "native-soft-wrap" },
          ),
        );
    if (
      !node.isText &&
      node.type.name !== "table" &&
      node.attrs.identity
    )
      ranges.push(
        Decoration.node(position, position + node.nodeSize, {
          "data-native-identity": String(node.attrs.identity),
        }),
      );
  });
  const draftAnchor = current.composerAnchor;
  if (
    current.composer &&
    current.asidesOpen &&
    !current.focus &&
    draftAnchor?.status === "attached" &&
    !draftAnchor.native?.region
  ) {
    const from = documentPosition(projection, draftAnchor.from);
    const to = documentPosition(projection, draftAnchor.to, -1);
    if (to > from)
      ranges.push(
        ...passageDecorations(state.doc, from, to, {
          class: "annotated-passage passage-focused",
        }),
      );
  }
  const threads = current.metadata.threads
    .filter(
      (thread) =>
        !thread.resolved &&
        (asideVisible(current, thread) || current.activeThread === thread.id),
    )
    .sort(
      (first, second) =>
        Number(first.id === current.activeThread) -
        Number(second.id === current.activeThread),
    );
  for (const thread of threads) {
    const anchor = anchors[thread.id] ?? thread.anchor;
    if (
      !anchor ||
      anchor.status === "detached" ||
      anchor.native?.region
    )
      continue;
    const from = documentPosition(projection, anchor.from);
    const to = documentPosition(projection, anchor.to, -1);
    if (to <= from) continue;
    const focused =
      current.activeThread === thread.id ||
      focusedAside === thread.id;
    const expanded =
      current.asidesOpen &&
      !current.focus &&
      asideExpanded(current, thread);
    ranges.push(
      ...passageDecorations(state.doc, from, to, {
        class: [
          asideVisible(current, thread) ? "aside-anchor" : "",
          expanded || focused ? "annotated-passage" : "",
          focused ? "passage-focused" : "",
        ].filter(Boolean).join(" "),
        "data-aside-thread": thread.id,
      }),
    );
  }
  if (!current.focus) for (const annotation of current.metadata.annotations) {
    if (annotation.status !== "open" || annotation.source.kind !== "document") continue;
    const anchor = annotation.source.liveAnchor ?? annotation.source.anchor;
    if (anchor.status !== "attached" || anchor.to > projection.text.length) continue;
    const from = documentPosition(projection, anchor.from);
    const to = documentPosition(projection, anchor.to, -1);
    if (to > from) ranges.push(...passageDecorations(state.doc, from, to, { class: "annotated-passage", "data-annotation-id": annotation.id }));
  }
  for (const [key, draft] of Object.entries(current.drafts)) {
    const source = draft.annotation?.source;
    if (!source || source.kind !== "document") continue;
    if (
      !draft.content.trim() &&
      !draft.annotation?.completed &&
      key !== activeAnnotationDraft
    )
      continue;
    const anchor = source.liveAnchor ?? source.anchor;
    if (anchor.status !== "attached" || anchor.to > projection.text.length) continue;
    const from = documentPosition(projection, anchor.from);
    const to = documentPosition(projection, anchor.to, -1);
    if (to > from) ranges.push(...passageDecorations(state.doc, from, to, { class: "annotation-draft-highlight", "data-annotation-draft": key }));
  }
  if (!current.focus) for (const decision of current.metadata.decisions) {
    const anchor = anchors[decision.id] ?? decision.anchor;
    if (!["open", "answered"].includes(decision.status) || !anchor || anchor.status === "detached") continue;
    const from = documentPosition(projection, anchor.from);
    const to = documentPosition(projection, anchor.to, -1);
    if (to > from) ranges.push(...passageDecorations(state.doc, from, to, { class: "aside-anchor", "data-decision-anchor": decision.id }));
  }
  const within = (proposal: { from: number; to: number }) =>
    !section ||
    (documentPosition(projection, proposal.from) < section.to &&
      documentPosition(projection, proposal.to, -1) > section.from);
  const visible = visibleSuggestions(current).filter(within);
  const tables = tableReview.read(model, currentSuggestions(current)).filter(table => table.proposals.some(proposal => visible.some(candidate => candidate.id === proposal.id)));
  const tableProposals = new Set(tables.flatMap(table => table.proposals.map(proposal => proposal.id)));
  for (const table of tables) {
    if (table.node) ranges.push(Decoration.node(table.position, table.position + table.node.nodeSize, { class: "suggestion-replaced" }));
    ranges.push(suggestionWidget(table.position + (table.node?.nodeSize ?? 0), table.identity, session, tableReview, onReview));
  }
  for (const proposal of visible) {
    if (tableProposals.has(proposal.id)) continue;
    const from = documentPosition(projection, proposal.from);
    const to = documentPosition(projection, proposal.to, -1);
    const end = state.doc.resolve(to);
    let position = end.pos;
    for (let depth = end.depth; depth > 0; depth -= 1) {
      if (
        end.node(depth).isTextblock ||
        end.node(depth).type.spec.tableRole === "table"
      )
        position = end.after(depth);
    }
    state.doc.nodesBetween(from, to, (node, start) => {
      if (!node.isBlock) return;
      if (from <= start + 1 && to >= start + node.nodeSize - 1) {
        ranges.push(
          Decoration.node(start, start + node.nodeSize, {
            class: "suggestion-replaced",
          }),
        );
        return false;
      }
    });
    ranges.push(suggestionWidget(position, proposal.id, session, null, onReview));
  }
  ranges.push(
    ...suggestionMarkers(
      current,
      projection,
      state.doc,
      0,
      new Set([
        ...tableProposals,
        ...currentSuggestions(current).filter((proposal) => !within(proposal)).map((proposal) => proposal.id),
      ]),
    ),
  );
  if (keyboardFocus) {
    const selected = state.selection.$from;
    for (let depth = selected.depth; depth > 0; depth -= 1) {
      if (
        selected.node(depth).type.spec.tableRole !== "cell" &&
        selected.node(depth).type.spec.tableRole !== "header_cell"
      )
        continue;
      ranges.push(
        Decoration.node(selected.before(depth), selected.after(depth), {
          class: "native-cell-focused",
        }),
      );
      break;
    }
  }
  return ranges;
}

export function tableNodeView(
  node: DocumentNode,
  comment: (table: DocumentNode) => void,
): NodeView {
  const element = window.document.createElement("div");
  element.className = "native-table";
  const controls = element.appendChild(window.document.createElement("div"));
  controls.className = "native-table-actions";
  controls.contentEditable = "false";
  controls.setAttribute("role", "toolbar");
  controls.setAttribute("aria-label", "Table actions");
  const asideRoot = createRoot(controls);
  let current = node;
  const render = () =>
    asideRoot.render(
      createElement(IconButton, {
        icon: MessageSquarePlus,
        label: "Add aside to table",
        agentControl: `table.aside:${current.attrs.identity}`,
        onPress: () => comment(current),
      }),
    );
  render();
  controls.addEventListener("mousedown", (event) => event.preventDefault());
  const table = new TableView(node, 25);
  element.appendChild(table.dom);
  table.table.style.minWidth = "";
  table.table.dataset.nativeIdentity = String(node.attrs.identity);
  return {
    dom: element,
    contentDOM: table.contentDOM,
    selectNode: () => {
      element.classList.add("ProseMirror-selectednode");
    },
    deselectNode: () => {
      element.classList.remove("ProseMirror-selectednode");
    },
    stopEvent: (event) => event.target instanceof Node && controls.contains(event.target),
    update: (next) => {
      const updated = table.update(next);
      if (updated) {
        current = next;
        render();
        table.table.style.minWidth = "";
        table.table.dataset.nativeIdentity = String(next.attrs.identity);
      }
      return updated;
    },
    ignoreMutation: (record) =>
      controls.contains(record.target) ||
      (record.type === "attributes" && record.target === element) ||
      table.ignoreMutation(record),
    destroy: () => queueMicrotask(() => asideRoot.unmount()),
  };
}
