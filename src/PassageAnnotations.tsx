import { ShortcutResolver, shortcutLabel, shortcutTooltip } from "./shortcuts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { captureAnchor } from "./domain";
import type { AsideDraft } from "./images";
import { draftSnapshot } from "./images";
import type { PassageSource } from "./passage-reference";
import { annotationTransferType, textRange } from "./passage-reference";
import { annotationSpaceBelow } from "./annotation-layout";
import { useDocumentSession, useSessionSelector, sameFields } from "./use-session";
import "./passage-annotations.css";
import { useAutoHideScrollbar } from "./use-auto-hide-scrollbar";
import { ArrowUp, X } from "lucide-react";
import IconButton from "./IconButton";
import CommentRecipients from "./CommentRecipients";

interface SelectionCandidate {
  source: PassageSource;
  range: Range;
  element: HTMLElement;
}

const scrollContainerSelector =
  ".document-scroll, .aside-reader-scroll, .aside-conversation-scroll, .response-scroll";
const annotationUiSelector =
  ".passage-annotation, .selection-comment-pill, .menu-popover, .context-menu-popover, [role='menu'], [role='listbox']";

export default memo(function PassageAnnotations({ active }: { active: boolean }) {
  const session = useDocumentSession();
  const state = useSessionSelector(
    session,
    (snapshot) => ({
      drafts: snapshot.drafts,
      annotations: snapshot.metadata.annotations,
      preferences: snapshot.preferences,
      documentId: snapshot.metadata.documentId,
    }),
    sameFields,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ key: string; token: number } | null>(null);
  const [selectionAction, setSelectionAction] = useState<SelectionCandidate | null>(null);
  const selectedKey = useRef<string | null>(null);
  selectedKey.current = selected;
  const selectionActionRef = useRef<SelectionCandidate | null>(null);
  selectionActionRef.current = selectionAction;
  const ranges = useRef(new Map<string, Range>());
  const reply = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const editor = event.target.closest<HTMLElement>(".reference-editor");
      if (editor) reply.current = editor;
      else if (!event.target.closest(".passage-annotation")) reply.current = null;
    };
    document.addEventListener("focusin", focus);
    return () => document.removeEventListener("focusin", focus);
  }, []);

  useEffect(() => {
    if (!active || !window.CSS?.highlights) return;
    const passages = [
      ...Object.entries(state.drafts)
        .filter(
          ([key, draft]) =>
            draft.annotation?.source.kind === "message" &&
            (key === selected || draft.content.trim() || draft.annotation.completed),
        )
        .map(([key]) => key),
      ...state.annotations
        .filter((annotation) => annotation.status === "open" && annotation.source.kind === "message")
        .map((annotation) => `annotation:${annotation.id}`),
    ].flatMap((key) => {
      const range = ranges.current.get(key);
      return range?.startContainer.isConnected ? [range] : [];
    });
    if (passages.length) CSS.highlights.set("inknb-annotation", new Highlight(...passages));
    else CSS.highlights.delete("inknb-annotation");
    return () => {
      CSS.highlights.delete("inknb-annotation");
    };
  }, [active, selected, state.drafts, state.annotations]);

  const readSelection = useCallback((): SelectionCandidate | null => {
    if (document.querySelector(".menu-popover, .context-menu-popover")) return null;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const selectedRange = selection.getRangeAt(0);
    const container = selectedRange.commonAncestorContainer;
    const element =
      container.nodeType === Node.TEXT_NODE
        ? container.parentElement
        : container instanceof HTMLElement
          ? container
          : null;
    if (
      !element ||
      element.closest(
        ".passage-annotation, .selection-comment-pill, .reference-editor, input, textarea, .document-history, .margin-note",
      )
    )
      return null;

    const current = session.getSnapshot();
    let source: PassageSource | null = null;
    const messageBody = element.closest<HTMLElement>("[data-message-content]");
    const message = messageBody?.closest<HTMLElement>(
      "[data-message-id], [data-source-message-id]",
    );
    const messageId = message?.dataset.messageId ?? message?.dataset.sourceMessageId;
    const thread = messageId
      ? current.metadata.threads.find((candidate) =>
          candidate.messages.some((item) => item.id === messageId),
        )
      : undefined;

    if (messageBody && message && thread && messageId) {
      const prefix = selectedRange.cloneRange();
      prefix.selectNodeContents(messageBody);
      prefix.setEnd(selectedRange.startContainer, selectedRange.startOffset);
      const from = prefix.toString().length;
      const quote = selectedRange.toString();
      source = {
        kind: "message",
        documentId: current.metadata.documentId,
        threadId: thread.id,
        messageId,
        field: messageBody.dataset.messageContent ?? "content",
        text: messageBody.textContent ?? "",
        from,
        to: from + quote.length,
        quote,
      };
    } else if (session.view?.dom.contains(container)) {
      const viewSelection = session.view.selection;
      if (viewSelection.to > viewSelection.from) {
        const anchor = session.model!.capture(
          captureAnchor(current.text, viewSelection),
        );
        source = {
          kind: "document",
          documentId: current.metadata.documentId,
          revision: current.metadata.revision,
          anchor,
          quote: session.view.passageText(anchor),
        };
      }
    }

    if (!source?.quote.trim()) return null;
    return {
      source,
      range: selectedRange.cloneRange(),
      element,
    };
  }, [session]);

  const dismissPending = useCallback(() => {
    const key = selectedKey.current;
    if (!key) return;
    const current = session.getSnapshot();
    const pending = current.drafts[key];
    if (!pending?.content.trim() && !pending?.annotation?.completed) {
      const drafts = { ...current.drafts };
      delete drafts[key];
      ranges.current.delete(key);
      session.update({ drafts });
      session.view?.refresh();
      setSelected(null);
    }
  }, [session]);

  useLayoutEffect(() => {
    const host = session.view?.dom.closest(".document-body");
    host?.dispatchEvent(
      new CustomEvent("inknb-active-annotation-draft", {
        detail: { key: active ? selected : null },
      }),
    );
  }, [active, selected, session, state.documentId]);

  useEffect(() => {
    if (!active) return;
    const current = session.getSnapshot();
    const staleKeys = Object.entries(current.drafts)
      .filter(
        ([key, draft]) =>
          key !== selectedKey.current &&
          draft.annotation &&
          !draft.content.trim() &&
          !draft.annotation.completed,
      )
      .map(([key]) => key);
    if (staleKeys.length) {
      const drafts = { ...current.drafts };
      for (const key of staleKeys) {
        delete drafts[key];
        ranges.current.delete(key);
      }
      session.update({ drafts });
      session.view?.refresh();
    }
    return () => {
      dismissPending();
    };
  }, [active, session, state.documentId, dismissPending]);

  const openComment = useCallback(
    (candidate: SelectionCandidate | null) => {
      if (!candidate) return;
      const current = session.getSnapshot();
      const pendingKey = selectedKey.current;
      const pending = pendingKey ? current.drafts[pendingKey] : null;
      const existing = Object.entries(current.drafts).find(
        ([, draft]) =>
          draft.annotation &&
          JSON.stringify(draft.annotation.source) === JSON.stringify(candidate.source),
      );
      const key = existing?.[0] ?? `annotation:${crypto.randomUUID()}`;
      ranges.current.set(key, candidate.range.cloneRange());
      setSelectionAction(null);
      setSelected(key);
      setFocusRequest({ key, token: Date.now() });

      const drafts = { ...current.drafts };
      if (
        pendingKey &&
        pendingKey !== key &&
        !pending?.content.trim() &&
        !pending?.annotation?.completed
      ) {
        delete drafts[pendingKey];
        ranges.current.delete(pendingKey);
      }
      if (!existing) {
        drafts[key] = {
          content: "",
          images: [],
          annotation: { source: candidate.source, completed: false },
        };
      } else if (existing[1].annotation?.completed) {
        drafts[key] = {
          ...existing[1],
          annotation: { ...existing[1].annotation, completed: false },
        };
      }
      session.update({ drafts });
      session.view?.refresh();
    },
    [session],
  );

  useEffect(() => {
    if (!active) {
      setSelectionAction(null);
      return;
    }
    let selectingWithPointer = false;
    let interactingInUi = false;

    const syncSelectionPill = () => {
      if (selectingWithPointer) return;
      const candidate = readSelection();
      setSelectionAction(candidate);
    };

    const pointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      interactingInUi = Boolean(target?.closest(annotationUiSelector));
      if (target?.closest(".selection-comment-pill")) return;
      selectingWithPointer = event.button === 0;
      setSelectionAction(null);
      if (!interactingInUi) dismissPending();
    };

    const pointerUp = (event: PointerEvent) => {
      const startedInUi = interactingInUi;
      selectingWithPointer = false;
      interactingInUi = false;
      if (startedInUi || event.button !== 0) return;
      queueMicrotask(syncSelectionPill);
    };

    const pointerCancel = () => {
      selectingWithPointer = false;
      interactingInUi = false;
    };

    const selectionChange = () => {
      if (selectingWithPointer) return;
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) {
        setSelectionAction(null);
      }
    };

    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && selectionActionRef.current) {
        setSelectionAction(null);
        return;
      }
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.length === 1 &&
        selectionActionRef.current
      ) {
        setSelectionAction(null);
      }
    };

    const keyUp = (event: KeyboardEvent) => {
      if (event.key.startsWith("Arrow") || event.key === "Shift") {
        queueMicrotask(syncSelectionPill);
      }
    };

    const contextMenu = () => {
      setSelectionAction(null);
    };

    const commentSelection = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId?: string }>).detail;
      if (detail?.documentId && detail.documentId !== session.getSnapshot().metadata.documentId)
        return;
      const liveCandidate = readSelection();
      if (liveCandidate) {
        openComment(liveCandidate);
        return;
      }
      if (selectionActionRef.current?.range.startContainer.isConnected) {
        openComment(selectionActionRef.current);
        return;
      }
      const view = session.view;
      if (view && view.selection.to > view.selection.from && session.model) {
        const current = session.getSnapshot();
        const anchor = session.model.capture(captureAnchor(current.text, view.selection));
        const quote = view.passageText(anchor);
        if (quote.trim()) {
          const element = view.passageElement(anchor);
          const range = document.createRange();
          range.selectNodeContents(element);
          openComment({
            source: {
              kind: "document",
              documentId: current.metadata.documentId,
              revision: current.metadata.revision,
              anchor,
              quote,
            },
            range,
            element,
          });
        }
      }
    };

    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("pointerup", pointerUp);
    document.addEventListener("pointercancel", pointerCancel, true);
    document.addEventListener("selectionchange", selectionChange);
    document.addEventListener("keydown", keyDown, true);
    document.addEventListener("keyup", keyUp);
    document.addEventListener("contextmenu", contextMenu, true);
    window.addEventListener("inknb-comment-selection", commentSelection);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("pointerup", pointerUp);
      document.removeEventListener("pointercancel", pointerCancel, true);
      document.removeEventListener("selectionchange", selectionChange);
      document.removeEventListener("keydown", keyDown, true);
      document.removeEventListener("keyup", keyUp);
      document.removeEventListener("contextmenu", contextMenu, true);
      window.removeEventListener("inknb-comment-selection", commentSelection);
    };
  }, [active, session, readSelection, dismissPending, openComment]);

  if (!active) return null;

  const shortcut = shortcutLabel("comment-selection", state.preferences);
  const identities = new Set([
    ...Object.entries(state.drafts)
      .filter(
        ([key, draft]) =>
          draft.annotation &&
          (key === selected || draft.content.trim() || draft.annotation.completed),
      )
      .map(([key]) => key),
    ...state.annotations
      .filter((annotation) => annotation.status === "open")
      .map((annotation) => `annotation:${annotation.id}`),
  ]);

  return (
    <>
      {selectionAction && (
        <SelectionCommentPill
          candidate={selectionAction}
          shortcut={shortcut}
          onComment={() => openComment(selectionAction)}
        />
      )}
      {[...identities].map((identity) => (
        <PassageAnnotation
          key={identity}
          identity={identity}
          sourceRange={ranges.current.get(identity)}
          reply={reply}
          focusToken={focusRequest?.key === identity ? focusRequest.token : 0}
          onClearSelection={(key) => {
            ranges.current.delete(key);
            if (selectedKey.current === key) setSelected(null);
          }}
        />
      ))}
    </>
  );
});

const SelectionCommentPill = memo(function SelectionCommentPill({
  candidate,
  shortcut,
  onComment,
}: {
  candidate: SelectionCandidate;
  shortcut: string;
  onComment: () => void;
}) {
  const session = useDocumentSession();
  const pillRef = useRef<HTMLDivElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement>(() => document.body);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    visibility: "hidden" | "visible";
    position: "fixed" | "absolute";
  }>({ left: 0, top: 0, visibility: "hidden", position: "absolute" });

  useLayoutEffect(() => {
    let frame = 0;
    const place = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      const range = candidate.range;
      if (!range.startContainer.isConnected) {
        setPosition((current) =>
          current.visibility === "hidden" ? current : { ...current, visibility: "hidden" },
        );
        return;
      }
      let bounds: { left: number; top: number; right: number; bottom: number } | undefined;
      const rangeRect = range.getBoundingClientRect();
      if (rangeRect.width > 0 || rangeRect.height > 0) {
        bounds = rangeRect;
      } else if (candidate.source.kind === "document" && session.surface) {
        bounds = session.surface.anchorBounds(
          candidate.source.liveAnchor ?? candidate.source.anchor,
        );
      }
      if (!bounds) {
        setPosition((current) =>
          current.visibility === "hidden" ? current : { ...current, visibility: "hidden" },
        );
        return;
      }

      const viewport = {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      };
      for (let parent: Element | null = candidate.element; parent; parent = parent.parentElement) {
        if (!parent.matches(scrollContainerSelector)) continue;
        const rectangle = parent.getBoundingClientRect();
        viewport.left = Math.max(viewport.left, rectangle.left);
        viewport.top = Math.max(viewport.top, rectangle.top);
        viewport.right = Math.min(viewport.right, rectangle.right);
        viewport.bottom = Math.min(viewport.bottom, rectangle.bottom);
      }

      const width = pillRef.current?.offsetWidth ?? 116;
      const height = pillRef.current?.offsetHeight ?? 32;
      const gap = 6;
      const belowTop = bounds.bottom + gap;
      const aboveTop = bounds.top - height - gap;
      const top =
        belowTop + height <= viewport.bottom - 8 || aboveTop < viewport.top + 8
          ? belowTop
          : aboveTop;
      const centeredLeft = bounds.left + (bounds.right - bounds.left) / 2 - width / 2;
      const left = Math.max(
        viewport.left + 8,
        Math.min(centeredLeft, viewport.right - width - 8),
      );

      if (
        bounds.bottom <= viewport.top ||
        bounds.top >= viewport.bottom ||
        bounds.right <= viewport.left ||
        bounds.left >= viewport.right
      ) {
        setPosition((current) =>
          current.visibility === "hidden" ? current : { ...current, visibility: "hidden" },
        );
        return;
      }

      const scroller = candidate.element.closest(scrollContainerSelector);
      if (scroller instanceof HTMLElement) {
        if (getComputedStyle(scroller).position === "static")
          scroller.style.position = "relative";
        const scrollerBounds = scroller.getBoundingClientRect();
        const absTop = top - scrollerBounds.top + scroller.scrollTop;
        const absLeft = left - scrollerBounds.left + scroller.scrollLeft;
        setPortalTarget((current) => (current === scroller ? current : scroller));
        setPosition((current) =>
          current.left === absLeft &&
          current.top === absTop &&
          current.visibility === "visible" &&
          current.position === "absolute"
            ? current
            : { left: absLeft, top: absTop, visibility: "visible", position: "absolute" },
        );
        return;
      }

      setPortalTarget((current) => (current === document.body ? current : document.body));
      setPosition((current) =>
        current.left === left &&
        current.top === top &&
        current.visibility === "visible" &&
        current.position === "fixed"
          ? current
          : { left, top, visibility: "visible", position: "fixed" },
      );
    };

    place();
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    const observer = new ResizeObserver(schedule);
    if (pillRef.current) observer.observe(pillRef.current);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", place, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", place, true);
    };
  }, [candidate, session, portalTarget]);

  return createPortal(
    <div
      ref={pillRef}
      className="selection-comment-pill"
      style={position}
      role="toolbar"
      aria-label="Selection actions"
    >
      <button
        type="button"
        className="selection-comment-button"
        data-inknb-control="annotation.trigger"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onComment}
      >
        <span>Comment</span>
        {shortcut && <kbd className="selection-comment-shortcut">{shortcut}</kbd>}
      </button>
    </div>,
    portalTarget,
  );
});

const PassageAnnotation = memo(function PassageAnnotation({
  identity,
  sourceRange,
  reply,
  focusToken,
  onClearSelection,
}: {
  identity: string;
  sourceRange?: Range;
  reply: RefObject<HTMLElement | null>;
  focusToken: number;
  onClearSelection: (key: string) => void;
}) {
  const session = useDocumentSession();
  const state = useSessionSelector(
    session,
    (snapshot) => ({
      ready: snapshot.ready,
      epoch: snapshot.epoch,
      metadata: snapshot.metadata,
      preferences: snapshot.preferences,
      draft: snapshot.drafts[identity],
    }),
    sameFields,
  );
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    maxWidth?: number;
    clipPath: string;
    visibility: "hidden" | "visible";
    position: "fixed" | "absolute";
  }>({ left: 0, top: 0, clipPath: "none", visibility: "hidden", position: "absolute" });
  const [portalTarget, setPortalTarget] = useState<HTMLElement>(() => document.body);
  const [sending, setSending] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [notice, setNotice] = useState("");
  const popup = useRef<HTMLDivElement>(null);
  const comment = useRef<HTMLTextAreaElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const reserved = useRef<HTMLElement | null>(null);
  const shortcuts = useRef(new ShortcutResolver());
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const insertion = useRef<{ destination: HTMLElement; id: string } | null>(null);
  const lastFocusedToken = useRef(0);
  const work = state.metadata.annotations.find(
    (annotation) => identity === `annotation:${annotation.id}`,
  );
  const draft = useMemo(
    () =>
      state.draft ??
      (work
        ? {
            content: work.comment,
            images: [],
            annotation: { source: work.source, completed: true },
          }
        : null),
    [state.draft, work],
  );
  const annotation = draft?.annotation;
  useAutoHideScrollbar(comment, Boolean(annotation && !annotation.completed));

  useEffect(() => {
    if (
      !focusToken ||
      focusToken === lastFocusedToken.current ||
      !annotation ||
      annotation.completed ||
      position.visibility !== "visible"
    )
      return;
    lastFocusedToken.current = focusToken;
    const frame = requestAnimationFrame(() => {
      const textarea = comment.current;
      if (!textarea) return;
      textarea.focus({ preventScroll: true });
      const card = popup.current;
      const scroller = card?.closest(scrollContainerSelector);
      if (card && scroller instanceof HTMLElement) {
        const cardBounds = card.getBoundingClientRect();
        const scrollerBounds = scroller.getBoundingClientRect();
        if (cardBounds.bottom > scrollerBounds.bottom - 16) {
          scroller.scrollBy({
            top: cardBounds.bottom - scrollerBounds.bottom + 24,
            behavior: "smooth",
          });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusToken, annotation?.completed, position.visibility]);

  const notify = (message: string) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    setAnnouncement(message);
    noticeTimer.current = setTimeout(() => {
      setNotice("");
      setAnnouncement("");
    }, 4000);
  };

  const addToReply = () => {
    if (!annotation || sending) return;
    insertion.current = null;
    const destination = reply.current;
    if (!destination?.isConnected || !destination.getClientRects().length) {
      notify("Open a reply to add this comment. Double-click to edit.");
      return;
    }
    const id = crypto.randomUUID();
    const inserted = !destination.dispatchEvent(
      new CustomEvent("inknb-insert-annotation", {
        cancelable: true,
        detail: {
          id,
          source: annotation.source,
          comment: draft.content,
          ...(work ? { annotationId: work.id } : {}),
        },
      }),
    );
    if (inserted) insertion.current = { destination, id };
    notify(inserted ? "Added to your reply." : "Already in your reply.");
  };

  const edit = () => {
    if (!annotation || sending) return;
    clearTimeout(noticeTimer.current);
    setNotice("");
    const current = session.getSnapshot();
    session.update({
      drafts: {
        ...current.drafts,
        [identity]: {
          ...draft,
          content: draft?.content ?? "",
          images: draft?.images ?? [],
          annotation: {
            ...annotation,
            completed: false,
            ...(work ? { expectedComment: work.comment } : {}),
          },
        },
      },
    });
    session.view?.refresh();
    requestAnimationFrame(() => comment.current?.focus({ preventScroll: true }));
  };

  const dismiss = (restoreEditorFocus = false) => {
    if (work) {
      void session.dismissAnnotation(work.id).catch((error) => session.fail(error));
      if (restoreEditorFocus) session.surface?.focus();
      return;
    }
    const drafts = { ...session.getSnapshot().drafts };
    delete drafts[identity];
    onClearSelection(identity);
    session.update({ drafts });
    session.view?.refresh();
    if (restoreEditorFocus) session.surface?.focus();
  };

  useLayoutEffect(
    () => () => {
      clearTimeout(noticeTimer.current);
      if (reserved.current) {
        annotationSpaceBelow(reserved.current, identity, 0);
        reserved.current = null;
      }
    },
    [identity],
  );

  useLayoutEffect(() => {
    if (!annotation) return;
    let frame = 0;
    const place = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      const source = annotation.source;
      let sourceElement: Element | null | undefined =
        sourceRange?.startContainer.parentElement;
      let passageRange = sourceRange?.startContainer.isConnected ? sourceRange : null;
      let bounds:
        | { left: number; top: number; right: number; bottom: number }
        | undefined = sourceRange?.startContainer.isConnected
        ? sourceRange.getBoundingClientRect()
        : undefined;
      if (source.kind === "document" && session.surface) {
        const anchor = source.liveAnchor ?? source.anchor;
        const textLength = session.getSnapshot().text.length;
        if (anchor.status === "attached" && anchor.from >= 0 && anchor.to <= textLength) {
          sourceElement = session.surface.passageElement(anchor);
          bounds = session.surface.anchorBounds(anchor);
        } else {
          sourceElement = null;
          bounds = undefined;
        }
      }
      if (!bounds && source.kind === "message") {
        const element = document.querySelector(
          `[data-message-id="${source.messageId}"] [data-message-content="${source.field}"], [data-source-message-id="${source.messageId}"][data-message-content="${source.field}"]`,
        );
        if (element?.textContent === source.text) {
          sourceElement = element;
          passageRange = textRange(element, source.from, source.to);
          bounds = passageRange?.getBoundingClientRect();
        }
      }
      const messageContainer =
        passageRange?.endContainer.nodeType === Node.TEXT_NODE
          ? passageRange.endContainer.parentElement
          : passageRange?.endContainer instanceof Element
            ? passageRange.endContainer
            : passageRange?.startContainer.parentElement;
      const paragraph =
        source.kind === "document"
          ? sourceElement
          : (messageContainer?.closest(
              "p, h1, h2, h3, h4, h5, h6, li, pre, blockquote",
            ) ?? sourceElement);

      if (!(paragraph instanceof HTMLElement) || !bounds) {
        if (reserved.current) {
          annotationSpaceBelow(reserved.current, identity, 0);
          reserved.current = null;
        }
        setPosition((current) =>
          current.visibility === "hidden" ? current : { ...current, visibility: "hidden" },
        );
        return;
      }

      const height = popup.current?.offsetHeight ?? 44;
      if (reserved.current && reserved.current !== paragraph) {
        annotationSpaceBelow(reserved.current, identity, 0);
      }
      reserved.current = paragraph;
      const top = annotationSpaceBelow(paragraph, identity, height);

      const paragraphBounds = paragraph.getBoundingClientRect();
      const viewport = {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      };
      for (let parent = sourceElement; parent; parent = parent.parentElement) {
        if (!parent.matches(scrollContainerSelector)) continue;
        const rectangle = parent.getBoundingClientRect();
        viewport.left = Math.max(viewport.left, rectangle.left);
        viewport.top = Math.max(viewport.top, rectangle.top);
        viewport.right = Math.min(viewport.right, rectangle.right);
        viewport.bottom = Math.min(viewport.bottom, rectangle.bottom);
      }

      const maxWidth = Math.max(
        220,
        Math.min(360, Math.round(viewport.right - viewport.left - 16)),
      );
      const width = popup.current?.offsetWidth ?? maxWidth;
      const left = Math.max(
        viewport.left + 8,
        Math.min(paragraphBounds.left, viewport.right - width - 8),
      );

      if (
        top + height <= viewport.top ||
        top >= viewport.bottom ||
        paragraphBounds.right <= viewport.left ||
        paragraphBounds.left >= viewport.right
      ) {
        setPosition((current) =>
          current.visibility === "hidden" ? current : { ...current, visibility: "hidden" },
        );
        return;
      }

      const scroller = paragraph.closest(scrollContainerSelector);
      if (scroller instanceof HTMLElement) {
        if (getComputedStyle(scroller).position === "static")
          scroller.style.position = "relative";
        const scrollerBounds = scroller.getBoundingClientRect();
        const absTop = top - scrollerBounds.top + scroller.scrollTop;
        const absLeft = left - scrollerBounds.left + scroller.scrollLeft;
        setPortalTarget((current) => (current === scroller ? current : scroller));
        setPosition((current) =>
          current.left === absLeft &&
          current.top === absTop &&
          current.maxWidth === maxWidth &&
          current.clipPath === "none" &&
          current.visibility === "visible" &&
          current.position === "absolute"
            ? current
            : {
                left: absLeft,
                top: absTop,
                maxWidth,
                clipPath: "none",
                visibility: "visible",
                position: "absolute",
              },
        );
        return;
      }

      const clipPath = `inset(${Math.max(0, viewport.top - top)}px 0 ${Math.max(0, top + height - viewport.bottom)}px 0)`;
      setPortalTarget((current) => (current === document.body ? current : document.body));
      setPosition((current) =>
        current.left === left &&
        current.top === top &&
        current.maxWidth === maxWidth &&
        current.clipPath === clipPath &&
        current.visibility === "visible" &&
        current.position === "fixed"
          ? current
          : {
              left,
              top,
              maxWidth,
              clipPath,
              visibility: "visible",
              position: "fixed",
            },
      );
    };

    const element = comment.current;
    if (element) {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    }
    place();
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    const observer = new ResizeObserver(schedule);
    if (popup.current) observer.observe(popup.current);
    if (reserved.current) {
      observer.observe(reserved.current);
      const viewport = reserved.current.closest(scrollContainerSelector);
      if (viewport) observer.observe(viewport);
    }
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", place, true);
    document.addEventListener("inknb-annotations-layout", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("inknb-annotations-layout", schedule);
    };
  }, [annotation, draft?.content, sourceRange, session, state.ready, state.epoch, portalTarget, identity]);

  async function send() {
    if (sending || !draft?.content.trim()) return;
    setSending(true);
    let committed: AsideDraft | null = null;
    try {
      if (work && draft.annotation && !draft.annotation.completed) {
        const saved = session.getSnapshot().drafts[identity];
        await session.commitAnnotation(identity);
        const { drafts } = session.getSnapshot();
        if (drafts[identity] || !saved?.annotation)
          throw Error("This comment changed while it was being sent. Review it and send again.");
        committed = { ...saved, annotation: { ...saved.annotation, completed: true } };
        session.update({ drafts: { ...drafts, [identity]: committed } });
      }
      await session.sendAnnotation(identity);
      onClearSelection(identity);
      session.view?.refresh();
      setAnnouncement("Annotation sent in a new aside.");
    } catch (error) {
      const { drafts, metadata } = session.getSnapshot();
      if (committed?.annotation && draftSnapshot(drafts[identity]) === draftSnapshot(committed)) {
        const saved = metadata.annotations.find((candidate) => candidate.id === work?.id);
        const next = { ...drafts };
        if (saved?.status === "open" && saved.comment === committed.content)
          next[identity] = {
            ...committed,
            annotation: {
              ...committed.annotation,
              completed: false,
              expectedComment: committed.content,
            },
          };
        else delete next[identity];
        session.update({ drafts: next });
        session.view?.refresh();
      }
      session.fail(error);
    } finally {
      setSending(false);
    }
  }

  return createPortal(
    <>
      <span className="annotation-announcement" role="status" aria-live="polite">
        {announcement}
      </span>
      {annotation && (
        <div
          ref={popup}
          className="passage-annotation"
          data-shortcut-scope="annotation"
          data-completed={annotation.completed}
          data-empty={!draft.content.trim()}
          style={position}
          role="dialog"
          aria-label="Annotate passage"
          onKeyDown={(event) => {
            shortcuts.current.handle(
              event.nativeEvent,
              session.getSnapshot().preferences,
              "annotation",
              (command) => {
                if (command === "annotation.close") {
                  if (work && !annotation.completed) {
                    const drafts = { ...session.getSnapshot().drafts };
                    delete drafts[identity];
                    session.update({ drafts });
                    session.view?.refresh();
                    requestAnimationFrame(() => grip.current?.focus({ preventScroll: true }));
                  } else if (work || draft.content.trim()) {
                    if (document.activeElement instanceof HTMLElement)
                      document.activeElement.blur();
                    session.surface?.focus();
                  } else {
                    dismiss(true);
                  }
                }
                if (command === "annotation.edit" && annotation.completed) edit();
                if (command === "annotation.send") {
                  if (
                    event.key === "Enter" &&
                    event.target !== comment.current &&
                    !event.metaKey &&
                    !event.ctrlKey
                  )
                    return false;
                  void send();
                }
              },
            );
          }}
        >
          <div className="passage-annotation-row">
            {annotation.completed && (
              <button
                type="button"
                ref={grip}
                className="annotation-token"
                data-inknb-control={`annotation.token:${work?.id ?? identity}`}
                draggable={!sending}
                title={shortcutTooltip("Edit annotation", "annotation.edit", state.preferences)}
                aria-label={
                  annotation.completed
                    ? `Annotation: ${draft.content || annotation.source.quote}. Double-click to edit. Click to add to your active reply, or drag into a reply.`
                    : "Drag annotation into a reply or choose a destination"
                }
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  if (event.detail <= 1) addToReply();
                }}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const added = insertion.current;
                  insertion.current = null;
                  added?.destination.dispatchEvent(
                    new CustomEvent("inknb-remove-annotation", { detail: added.id }),
                  );
                  edit();
                }}
                onDragEnd={(event) => {
                  if (!work && event.dataTransfer.dropEffect === "copy") dismiss();
                }}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "copy";
                  event.dataTransfer.setData(
                    annotationTransferType,
                    JSON.stringify({
                      source: annotation.source,
                      comment: draft.content,
                      ...(work ? { annotationId: work.id } : {}),
                    }),
                  );
                }}
              >
                {draft.content || annotation.source.quote}
              </button>
            )}
            {!annotation.completed && (
              <textarea
                ref={comment}
                value={draft.content}
                rows={1}
                aria-label="Comment on selected passage"
                data-inknb-control={`annotation.comment:${identity}`}
                title={shortcutTooltip("Send annotation", "annotation.send", state.preferences)}
                aria-description={shortcutTooltip(
                  "Send in a new aside",
                  "annotation.send",
                  state.preferences,
                )}
                placeholder="Comment…"
                disabled={sending}
                onChange={(event) => {
                  const current = session.getSnapshot();
                  session.update({
                    drafts: {
                      ...current.drafts,
                      [identity]: {
                        ...current.drafts[identity],
                        content: event.target.value,
                      },
                    },
                  });
                }}
              />
            )}
          </div>
          {notice && (
            <p className="annotation-notice" aria-hidden="true">
              {notice}
            </p>
          )}
          <div className="annotation-footer">
            <CommentRecipients
              metadata={state.metadata}
              preferences={state.preferences}
              draft={draft}
              controlId={identity}
              compact
              disabled={sending}
              onChange={(recipientAgentIds) => {
                const current = session.getSnapshot();
                session.update({
                  drafts: {
                    ...current.drafts,
                    [identity]: { ...draft, recipientAgentIds, recipientAgentId: undefined },
                  },
                });
              }}
            />
            {(draft.content.trim() || work || annotation.completed) && (
              <div className="annotation-actions">
                <IconButton
                  icon={X}
                  appearance="glyph"
                  label={work || annotation.completed ? "Delete annotation" : "Discard comment"}
                  agentControl={`annotation.delete:${identity}`}
                  disabled={sending}
                  onPress={() => dismiss(true)}
                />
                <IconButton
                  icon={ArrowUp}
                  appearance="glyph"
                  label={shortcutTooltip("Send in a new aside", "annotation.send", state.preferences)}
                  disabled={sending || !draft.content.trim()}
                  onPress={() => void send()}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </>,
    portalTarget,
  );
});
