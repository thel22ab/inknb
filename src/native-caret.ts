import { Plugin, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

const CARET_HEIGHT_RATIO = 1.2;

function elementAtSelection(view: EditorView, position: number): HTMLElement {
  const dom = view.domAtPos(position).node;
  if (dom instanceof HTMLElement) return dom;
  return dom.parentElement ?? view.dom;
}

function glyphVerticalBounds(
  view: EditorView,
  position: number,
  caretRect: { left: number; top: number; bottom: number },
): { top: number; bottom: number } | null {
  const { node, offset } = view.domAtPos(position);
  if (node.nodeType !== Node.TEXT_NODE) return null;
  const text = node.textContent ?? "";
  if (!text.length) return null;
  const candidates: number[] = [];
  if (offset < text.length) candidates.push(offset);
  if (offset > 0) candidates.push(offset - 1);
  let best: { top: number; bottom: number; distance: number } | null = null;
  for (const start of candidates) {
    const range = view.dom.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + 1);
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (!rect || rect.height <= 0) continue;
    const overlaps = rect.bottom > caretRect.top && rect.top < caretRect.bottom;
    if (!overlaps) continue;
    const distance = Math.min(
      Math.abs(rect.left - caretRect.left),
      Math.abs(rect.right - caretRect.left),
    );
    if (!best || distance < best.distance) {
      best = { top: rect.top, bottom: rect.bottom, distance };
    }
  }
  return best ? { top: best.top, bottom: best.bottom } : null;
}

function caretClientRect(view: EditorView, position: number): { left: number; top: number; bottom: number } | null {
  const selection = view.dom.ownerDocument.getSelection();
  if (
    selection &&
    selection.rangeCount > 0 &&
    selection.isCollapsed &&
    selection.anchorNode &&
    view.dom.contains(selection.anchorNode)
  ) {
    const range = selection.getRangeAt(0);
    const rect = range.getClientRects()[0];
    if (rect && (rect.height > 0 || rect.left > 0 || rect.top > 0)) {
      return { left: rect.left, top: rect.top, bottom: rect.bottom };
    }
  }
  try {
    const coords = view.coordsAtPos(position);
    return { left: coords.left, top: coords.top, bottom: coords.bottom };
  } catch {
    return null;
  }
}

export function nativeCaretPlugin(host: HTMLElement): Plugin {
  return new Plugin({
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      const win = doc.defaultView ?? window;
      const caret = doc.createElement("div");
      caret.className = "native-caret";
      caret.setAttribute("aria-hidden", "true");
      caret.hidden = true;
      host.append(caret);

      let frame = 0;
      let destroyed = false;
      let lastKey = "";
      let blinkTimer = 0;

      const hide = () => {
        caret.hidden = true;
        delete editorView.dom.dataset.customCaret;
      };

      const resetBlink = () => {
        caret.dataset.moving = "true";
        win.clearTimeout(blinkTimer);
        blinkTimer = win.setTimeout(() => {
          delete caret.dataset.moving;
        }, 500);
      };

      const render = () => {
        frame = 0;
        if (destroyed) return;
        const { selection } = editorView.state;
        const visible =
          doc.hasFocus() &&
          doc.activeElement === editorView.dom &&
          editorView.hasFocus() &&
          !editorView.composing &&
          !editorView.dom.classList.contains("ProseMirror-hideselection") &&
          selection instanceof TextSelection &&
          selection.empty;

        if (!visible) {
          hide();
          return;
        }

        const rect = caretClientRect(editorView, selection.from);
        if (!rect) {
          hide();
          return;
        }

        const element = elementAtSelection(editorView, selection.from);
        const fontSize = parseFloat(win.getComputedStyle(element).fontSize) || 17;
        const targetHeight = Math.round(fontSize * CARET_HEIGHT_RATIO);
        const glyph = glyphVerticalBounds(editorView, selection.from, rect);

        let top: number;
        let height: number;
        if (glyph) {
          const glyphHeight = glyph.bottom - glyph.top;
          height = Math.min(Math.round(glyphHeight), targetHeight);
          top = glyph.top + (glyphHeight - height) / 2;
        } else {
          const rectHeight = rect.bottom - rect.top;
          height = rectHeight > 0 ? Math.min(Math.round(rectHeight), targetHeight) : targetHeight;
          top = rect.top + Math.max(0, (rectHeight - height) / 2);
        }

        editorView.dom.dataset.customCaret = "true";
        caret.hidden = false;
        const parent =
          caret.offsetParent?.getBoundingClientRect() ??
          host.getBoundingClientRect();
        const left = rect.left - parent.left;
        const relativeTop = top - parent.top;

        caret.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(relativeTop)}px, 0)`;
        caret.style.height = `${Math.max(12, height)}px`;

        const key = `${Math.round(left)}:${Math.round(relativeTop)}:${height}`;
        if (key !== lastKey) {
          lastKey = key;
          resetBlink();
        }
      };

      const schedule = () => {
        if (destroyed || frame) return;
        frame = win.requestAnimationFrame(render);
      };

      const onFocus = () => {
        lastKey = "";
        schedule();
      };
      const onBlur = () => hide();
      const onSelectionChange = () => schedule();
      const onCompositionStart = () => hide();
      const onCompositionEnd = () => schedule();
      const onScroll = () => schedule();
      const onResize = () => schedule();

      editorView.dom.addEventListener("focus", onFocus);
      editorView.dom.addEventListener("blur", onBlur);
      editorView.dom.addEventListener("compositionstart", onCompositionStart);
      editorView.dom.addEventListener("compositionend", onCompositionEnd);
      editorView.dom.addEventListener("scroll", onScroll, true);
      doc.addEventListener("selectionchange", onSelectionChange);
      win.addEventListener("focus", onFocus);
      win.addEventListener("blur", onBlur);
      win.addEventListener("resize", onResize);

      const resizeObserver = new ResizeObserver(() => schedule());
      resizeObserver.observe(editorView.dom);
      resizeObserver.observe(host);

      schedule();

      return {
        update() {
          schedule();
        },
        destroy() {
          destroyed = true;
          if (frame) win.cancelAnimationFrame(frame);
          win.clearTimeout(blinkTimer);
          resizeObserver.disconnect();
          editorView.dom.removeEventListener("focus", onFocus);
          editorView.dom.removeEventListener("blur", onBlur);
          editorView.dom.removeEventListener("compositionstart", onCompositionStart);
          editorView.dom.removeEventListener("compositionend", onCompositionEnd);
          editorView.dom.removeEventListener("scroll", onScroll, true);
          doc.removeEventListener("selectionchange", onSelectionChange);
          win.removeEventListener("focus", onFocus);
          win.removeEventListener("blur", onBlur);
          win.removeEventListener("resize", onResize);
          delete editorView.dom.dataset.customCaret;
          caret.remove();
        },
      };
    },
  });
}
