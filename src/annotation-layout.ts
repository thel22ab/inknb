interface AnnotationSpace {
  heights: Map<string, number>;
  property: "padding-bottom" | "margin-bottom";
  basePadding: number;
  baseMargin: number;
  appliedPadding: number;
  style: HTMLStyleElement;
}

const spaces = new Map<HTMLElement, AnnotationSpace>();
const topGap = 8;
const stackGap = 8;
const bottomGap = 8;

function elementSelector(element: HTMLElement): string {
  const identity = element.dataset.nativeIdentity;
  if (identity) return `[data-native-identity="${CSS.escape(identity)}"]`;
  const path: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const position = node.parentElement
      ? Array.from(node.parentElement.children).indexOf(node) + 1
      : 1;
    path.unshift(`${node.tagName.toLowerCase()}:nth-child(${position})`);
  }
  return path.join(" > ");
}

function contentBottom(element: HTMLElement, space?: AnnotationSpace): number {
  if (space?.property === "margin-bottom" || element.matches("pre, blockquote, .native-table"))
    return element.getBoundingClientRect().bottom;
  const content = element.querySelector(":scope > .tableWrapper") ?? element;
  const range = document.createRange();
  range.selectNodeContents(content);
  const bounds = range.getBoundingClientRect();
  if (bounds.height > 0) return bounds.bottom;
  return element.getBoundingClientRect().bottom - (space?.appliedPadding ?? 0);
}

export function annotationSpaceBelow(
  element: HTMLElement,
  identity: string,
  height: number,
): number {
  let space = spaces.get(element);
  if (!space && height > 0) {
    const computed = getComputedStyle(element);
    space = {
      heights: new Map(),
      property: element.matches("pre, blockquote, .native-table")
        ? "margin-bottom"
        : "padding-bottom",
      basePadding: parseFloat(computed.paddingBottom) || 0,
      baseMargin: parseFloat(computed.marginBottom) || 0,
      appliedPadding: 0,
      style: document.createElement("style"),
    };
    document.head.append(space.style);
    spaces.set(element, space);
  }
  if (!space) return contentBottom(element) + topGap;

  const previous = space.heights.get(identity) ?? 0;
  if (height > 0) space.heights.set(identity, height);
  else space.heights.delete(identity);

  let offset = 0;
  for (const [key, reserved] of space.heights) {
    if (key === identity) break;
    offset += reserved + stackGap;
  }

  let changed = previous !== height;
  if (!space.heights.size || !element.isConnected) {
    space.style.remove();
    spaces.delete(element);
    if (changed)
      requestAnimationFrame(() =>
        document.dispatchEvent(new Event("inknb-annotations-layout")),
      );
    return contentBottom(element) + topGap;
  }

  const heights = [...space.heights.values()];
  const stackHeight =
    heights.reduce((sum, reserved) => sum + reserved, 0) +
    Math.max(0, heights.length - 1) * stackGap;
  const totalNeeded = topGap + stackHeight + bottomGap;
  const selector = elementSelector(element);
  let rule: string;
  if (space.property === "margin-bottom") {
    const target = Math.max(space.baseMargin, totalNeeded);
    space.appliedPadding = 0;
    rule = `${selector} { margin-bottom: ${target}px !important; }`;
  } else {
    const extra = Math.max(0, totalNeeded - space.baseMargin);
    space.appliedPadding = extra;
    rule = `${selector} { padding-bottom: ${space.basePadding + extra}px !important; }`;
  }
  if (space.style.textContent !== rule) {
    space.style.textContent = rule;
    changed = true;
  }
  if (changed)
    requestAnimationFrame(() =>
      document.dispatchEvent(new Event("inknb-annotations-layout")),
    );
  return contentBottom(element, space) + topGap + offset;
}
