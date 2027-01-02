import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Fragment } from "prosemirror-model";
import type { Node as DocumentNode } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { TableView } from "prosemirror-tables";
import { asideVisible } from "./aside-state";
import { captureAnchor } from "./domain";
import { LinkGesture, linkMarkView } from "./link-gesture";
import { equationElement, imageNodeView } from "./native-node-views";
import { nativeSchema } from "./native-schema";
import { documentPosition, sourcePosition } from "./native-source";
import type { SessionState } from "./session";
import { shortcutLabel } from "./shortcuts";
import type { WindowDocument } from "./window-document";
import "mathlive/fonts.css";
import "./native-editor.css";

export interface SectionRange {
  from: number;
  to: number;
}

export function sectionRange(
  document: DocumentNode,
  headingId: string,
): SectionRange | null {
  let range: SectionRange | null = null;
  document.descendants((node, position, parent, index) => {
    if (range) return false;
    if (node.type.name !== "heading" || node.attrs.identity !== headingId || !parent) return;
    let to = position + node.nodeSize;
    for (let next = index + 1; next < parent.childCount; next += 1) {
      const sibling = parent.child(next);
      if (sibling.type.name === "heading" && sibling.attrs.level <= node.attrs.level) break;
      to += sibling.nodeSize;
    }
    range = { from: position, to };
    return false;
  });
  return range;
}

function sectionDocument(document: DocumentNode, range: SectionRange): DocumentNode {
  const start = document.resolve(range.from);
  const children: DocumentNode[] = [];
  let position = range.from;
  for (let index = start.index(); position < range.to; index += 1) {
    const child = start.parent.child(index);
    children.push(child);
    position += child.nodeSize;
  }
  return nativeSchema.nodes.doc.create(document.attrs, Fragment.fromArray(children));
}

export function commentOnRange(session: WindowDocument, range: SectionRange): void {
  const model = session.model;
  if (!model) return;
  const state = session.getSnapshot();
  const draft = state.drafts.new;
  if (
    state.composer &&
    (draft?.content.trim() || draft?.images.length || draft?.annotations?.length)
  )
    return;
  const from = sourcePosition(model.projection, range.from);
  const to = Math.max(from, sourcePosition(model.projection, range.to, -1));
  session.update({
    composer: true,
    composerPreviewAnchor: null,
    composerAnchor: model.capture(captureAnchor(state.text, { from, to })),
    activeThread: null,
  });
}

function asideDecorations(
  document: DocumentNode,
  session: WindowDocument,
  state: SessionState,
  range: SectionRange,
): DecorationSet {
  const projection = session.model!.projection;
  const anchors = state.metadata.threads
    .filter((thread) => !thread.resolved && asideVisible(state, thread))
    .flatMap((thread) => (thread.anchor ? [thread.anchor] : []));
  if (state.composer && state.composerAnchor) anchors.push(state.composerAnchor);
  return DecorationSet.create(
    document,
    anchors.flatMap((anchor) => {
      if (anchor.status === "detached" || anchor.from === anchor.to) return [];
      const from = Math.max(range.from, documentPosition(projection, anchor.from)) - range.from;
      const to = Math.min(range.to, documentPosition(projection, anchor.to, -1)) - range.from;
      return to > from ? [Decoration.inline(from, to, { class: "aside-anchor" })] : [];
    }),
  );
}

export default function MapSection({
  session,
  state,
  range,
  label,
  onSelection,
}: {
  session: WindowDocument;
  state: SessionState;
  range: SectionRange;
  label: string;
  onSelection: (range: SectionRange | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const offset = useRef(range.from);
  const receive = useRef(onSelection);
  receive.current = onSelection;
  const [pill, setPill] = useState<{ left: number; top: number } | null>(null);
  const source = session.model!.state.doc;
  const shortcut = shortcutLabel("comment-selection", state.preferences);
  useLayoutEffect(() => {
    const element = host.current!;
    const links = new LinkGesture(
      () => session.getWorkingSnapshot().path,
      (reference) => session.openAside(reference),
      (error) => session.fail(error),
    );
    const equation = (node: DocumentNode) => {
      const { element, field } = equationElement(node);
      field.readOnly = true;
      return { dom: element, ignoreMutation: () => true };
    };
    const editor = new EditorView(element, {
      state: EditorState.create({ doc: nativeSchema.nodes.doc.createAndFill()! }),
      editable: () => false,
      attributes: {
        class: "native-content",
        "aria-label": "Section",
        "aria-readonly": "true",
        tabindex: "0",
      },
      markViews: { link: linkMarkView },
      nodeViews: {
        table: (node) => {
          const table = new TableView(node, 25);
          const wrapper = document.createElement("div");
          wrapper.className = "native-table";
          wrapper.append(table.dom);
          table.table.style.minWidth = "";
          return {
            dom: wrapper,
            contentDOM: table.contentDOM,
            ignoreMutation: () => true,
          };
        },
        math: equation,
        math_block: equation,
        image: (node) => imageNodeView(node, () => session.getWorkingSnapshot().path),
      },
      handleDOMEvents: {
        pointerdown: (_view, event) => {
          links.pointerDown(event);
          return false;
        },
        pointermove: (_view, event) => {
          links.pointerMove(event);
          return false;
        },
        click: (_view, event) => links.click(event),
      },
      dispatchTransaction: (transaction) => {
        if (transaction.docChanged) return;
        editor.updateState(editor.state.apply(transaction));
        const { from, to, empty } = editor.state.selection;
        receive.current(
          empty ? null : { from: from + offset.current, to: to + offset.current },
        );
        if (empty) {
          setPill(null);
          return;
        }
        const end = editor.coordsAtPos(to, -1);
        const bounds = element.getBoundingClientRect();
        setPill({
          left: Math.min(bounds.width - 120, Math.max(0, end.left - bounds.left)),
          top: end.bottom - bounds.top + 4,
        });
      },
    });
    view.current = editor;
    if (document.activeElement?.matches(".map-reader")) editor.dom.focus({ preventScroll: true });
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [session]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    offset.current = range.from;
    const next = sectionDocument(source, range);
    if (!editor.state.doc.eq(next)) {
      editor.updateState(EditorState.create({ doc: next }));
      receive.current(null);
      setPill(null);
    }
    editor.setProps({
      decorations: () => asideDecorations(editor.state.doc, session, state, range),
    });
  }, [session, source, range.from, range.to, state.metadata.threads, state.composerAnchor, state.composer, state.threadExpansions]);
  useEffect(() => {
    if (!pill) return;
    const clear = () => {
      if (getSelection()?.isCollapsed) setPill(null);
    };
    document.addEventListener("selectionchange", clear);
    return () => document.removeEventListener("selectionchange", clear);
  }, [pill]);
  return (
    <div className="map-section" role="document" aria-label={label}>
      <div ref={host} />
      {pill && !state.composer && (
        <div className="selection-comment-pill" style={pill}>
          <button
            type="button"
            className="selection-comment-button"
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("inknb-map-command", { detail: "comment-selection", cancelable: true }),
              )
            }
          >
            <span>Comment</span>
            {shortcut && <kbd className="selection-comment-shortcut">{shortcut}</kbd>}
          </button>
        </div>
      )}
    </div>
  );
}
