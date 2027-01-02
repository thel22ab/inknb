import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Node as DocumentNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { captureAnchor } from "./domain";
import { documentDecorations, tableNodeView } from "./document-view";
import { LinkGesture, linkMarkView } from "./link-gesture";
import { equationElement, imageNodeView } from "./native-node-views";
import { sourcePosition } from "./native-source";
import type { SessionState } from "./session";
import { shortcutLabel } from "./shortcuts";
import { openSuggestion } from "./suggestion-markers";
import { TableSuggestionReview } from "./table-suggestions";
import type { WindowDocument } from "./window-document";
import "mathlive/fonts.css";
import "./native-editor.css";
import "./document-review.css";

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

function sectionDecorations(document: DocumentNode, range: SectionRange): Decoration[] {
  const decorations: Decoration[] = [];
  document.descendants((node, position) => {
    const end = position + node.nodeSize;
    if (end <= range.from || position >= range.to) {
      if (node.isBlock)
        decorations.push(Decoration.node(position, end, { class: "outside-section" }));
      return false;
    }
    if (position === range.from)
      decorations.push(Decoration.node(position, end, { class: "section-start" }));
    return !(position >= range.from && end <= range.to);
  });
  return decorations;
}

function equationView(node: DocumentNode) {
  const { element, field } = equationElement(node);
  field.readOnly = true;
  return {
    dom: element,
    stopEvent: () => true,
    ignoreMutation: () => true,
    update: (next: DocumentNode) => {
      if (next.type !== node.type) return false;
      if (field.value !== next.attrs.value)
        field.setValue(String(next.attrs.value), { silenceNotifications: true });
      return true;
    },
  };
}

export default function MapSection({
  session,
  state,
  range,
  label,
  onSelection,
  onReview,
}: {
  session: WindowDocument;
  state: SessionState;
  range: SectionRange;
  label: string;
  onSelection: (range: SectionRange | null) => void;
  onReview: (proposalId: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const bounds = useRef(range);
  bounds.current = range;
  const receive = useRef(onSelection);
  receive.current = onSelection;
  const review = useRef(onReview);
  review.current = onReview;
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
    const tableReview = new TableSuggestionReview(
      () => view.current?.updateState(view.current.state),
      (error) => session.fail(error),
    );
    const selectSection = (editor: EditorView) => {
      const { from, to } = bounds.current;
      editor.dispatch(
        editor.state.tr.setSelection(
          TextSelection.between(editor.state.doc.resolve(from), editor.state.doc.resolve(to)),
        ),
      );
    };
    const editor = new EditorView(element, {
      state: EditorState.create({ doc: session.model!.state.doc }),
      editable: () => false,
      attributes: {
        class: "native-content",
        "aria-label": "Section",
        "aria-readonly": "true",
        tabindex: "0",
      },
      markViews: { link: linkMarkView },
      nodeViews: {
        table: (node, _view, getPosition) =>
          tableNodeView(node, (table) => {
            const position = getPosition();
            if (position !== undefined)
              commentOnRange(session, { from: position + 1, to: position + table.nodeSize - 1 });
          }),
        math: equationView,
        math_block: equationView,
        image: (node) => imageNodeView(node, () => session.getWorkingSnapshot().path),
      },
      handleKeyDown: (view, event) => {
        if (event.key.toLowerCase() !== "a" || !event.metaKey || event.shiftKey || event.altKey)
          return false;
        event.preventDefault();
        selectSection(view);
        return true;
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
        click: (_view, event) => links.click(event) || openSuggestion(event, session),
      },
      dispatchTransaction: (transaction) => {
        if (transaction.docChanged) return;
        editor.updateState(editor.state.apply(transaction));
        const { selection } = editor.state;
        const from = Math.max(selection.from, bounds.current.from);
        const to = Math.min(selection.to, bounds.current.to);
        receive.current(selection.empty || to <= from ? null : { from, to });
        if (selection.empty || to <= from) {
          setPill(null);
          return;
        }
        const end = editor.coordsAtPos(to, -1);
        const box = element.getBoundingClientRect();
        setPill({
          left: Math.min(box.width - 120, Math.max(0, end.left - box.left)),
          top: end.bottom - box.top + 4,
        });
      },
    });
    view.current = editor;
    editor.setProps({
      decorations: (current) => {
        const model = session.model;
        if (!model || current.doc !== model.state.doc) return DecorationSet.empty;
        return DecorationSet.create(current.doc, [
          ...sectionDecorations(current.doc, bounds.current),
          ...documentDecorations({
            state: current,
            session,
            model,
            tableReview,
            findRanges: [],
            focusedAside: null,
            activeAnnotationDraft: null,
            keyboardFocus: false,
            section: bounds.current,
            onReview: (proposalId) => review.current(proposalId),
          }),
        ]);
      },
    });
    if (document.activeElement?.matches(".map-reader")) editor.dom.focus({ preventScroll: true });
    return () => {
      view.current = null;
      editor.destroy();
      tableReview.destroy();
    };
  }, [session]);
  useLayoutEffect(() => {
    receive.current(null);
    setPill(null);
    view.current?.updateState(EditorState.create({ doc: view.current.state.doc }));
  }, [range.from, range.to]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (editor.state.doc !== source) {
      editor.updateState(EditorState.create({ doc: source }));
      receive.current(null);
      setPill(null);
    } else editor.updateState(editor.state);
  }, [source, state]);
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
