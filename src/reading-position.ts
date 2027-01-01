import type { NativeEditor } from "./native-editor";
import { documentScroll } from "./document-scroll";

interface ReadingPosition {
  view: NativeEditor;
  document: NativeEditor["editor"]["state"]["doc"];
  position: number;
  top: number;
  scrollTop: number;
}

const readingLineOffset = 80;
let retained: ReadingPosition | null = null;

function readingPosition(view: NativeEditor): ReadingPosition | null {
  const viewport = documentScroll(view.dom);
  const scrollTop = viewport.scrollTop;
  if (scrollTop <= 0 || !view.dom.getClientRects().length) return null;
  const document = view.editor.state.doc;
  if (
    retained?.view === view &&
    retained.document === document &&
    retained.scrollTop === scrollTop
  )
    return retained;
  const bounds = view.dom.getBoundingClientRect();
  const viewportTop = viewport.getBoundingClientRect().top;
  const target = view.editor.posAtCoords({
    left: bounds.left + Math.min(24, bounds.width / 2),
    top: viewportTop + readingLineOffset,
  });
  if (!target) return null;
  return {
    view,
    document,
    position: target.pos,
    top: view.editor.coordsAtPos(target.pos).top - viewportTop,
    scrollTop,
  };
}

export function preserveReadingPosition(
  view: NativeEditor | null | undefined,
  changeLayout: () => void,
): void {
  const reading = view ? readingPosition(view) : null;
  changeLayout();
  if (!reading) {
    retained = null;
    return;
  }
  const viewport = documentScroll(reading.view.dom);
  viewport.scrollTop +=
    reading.view.editor.coordsAtPos(reading.position).top -
    viewport.getBoundingClientRect().top -
    reading.top;
  retained = { ...reading, scrollTop: viewport.scrollTop };
}
