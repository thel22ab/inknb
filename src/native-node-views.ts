import type { Node as DocumentNode } from "prosemirror-model";
import type { NodeView } from "prosemirror-view";
import { MathfieldElement } from "mathlive";
import { observeImageAssets } from "./image-assets";

export function imageNodeView(
  node: DocumentNode,
  documentPath: () => string | null,
): NodeView {
  const image = document.createElement("img");
  image.alt = String(node.attrs.alt ?? "");
  image.dataset.nativeImage = String(node.attrs.identity);
  image.contentEditable = "false";
  image.draggable = false;
  image.addEventListener("load", () => {
    image.style.setProperty("--image-width", `${image.naturalWidth}px`);
  });
  const reference = String(node.attrs.src);
  const unsubscribe = observeImageAssets(
    documentPath,
    [reference],
    (assets) => {
      if (assets[reference]) image.src = assets[reference];
      else image.removeAttribute("src");
    },
    () => {
      image.alt ||= "Figure could not be loaded";
    },
  );
  return { dom: image, ignoreMutation: () => true, destroy: unsubscribe };
}

export function equationElement(node: DocumentNode): {
  element: HTMLElement;
  field: MathfieldElement;
} {
  const inline = node.type.name === "math";
  const element = document.createElement(inline ? "span" : "div");
  element.contentEditable = "false";
  const field = new MathfieldElement();
  element.append(field);
  field.setAttribute("value", String(node.attrs.value));
  field.mathVirtualKeyboardPolicy = "manual";
  field.setAttribute("aria-label", inline ? "Equation" : "Display equation");
  field.className = inline
    ? "native-equation"
    : "native-equation native-equation-block";
  return { element, field };
}
