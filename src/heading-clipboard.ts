import { DOMParser, DOMSerializer, Fragment, Slice } from "prosemirror-model";
import type { Node as DocumentNode } from "prosemirror-model";
import { nativeSchema } from "./native-schema";

const identityAttribute = "data-native-heading";
const levels = [1, 2, 3, 4, 5, 6];

export const headingClipboardSerializer = new DOMSerializer(
  {
    ...DOMSerializer.nodesFromSchema(nativeSchema),
    heading: (node) => [
      `h${node.attrs.level}`,
      { [identityAttribute]: node.attrs.identity },
      0,
    ],
  },
  DOMSerializer.marksFromSchema(nativeSchema),
);

export const headingClipboardParser = new DOMParser(nativeSchema, [
  ...levels.map((level) => ({
    tag: `h${level}[${identityAttribute}]`,
    node: "heading",
    getAttrs: (element: HTMLElement) => ({
      level,
      identity: element.getAttribute(identityAttribute),
    }),
  })),
  ...DOMParser.fromSchema(nativeSchema).rules,
]);

export function titledHeadingIdentities(document: DocumentNode): Set<string> {
  const identities = new Set<string>();
  document.descendants((node) => {
    if (node.type.name === "heading" && node.content.size && node.attrs.identity)
      identities.add(node.attrs.identity);
  });
  return identities;
}

export function releaseTakenHeadings(
  slice: Slice,
  document: DocumentNode,
  replaced: { from: number; to: number } | null,
): Slice {
  const taken = new Set<string>();
  document.descendants((node, position) => {
    if (node.type.name !== "heading" || !node.attrs.identity || !node.content.size) return;
    const leaving =
      replaced && replaced.from <= position + 1 && replaced.to >= position + node.nodeSize - 1;
    if (!leaving) taken.add(node.attrs.identity);
  });
  const release = (fragment: Fragment): Fragment =>
    Fragment.fromArray(
      fragment.content.map((node) => {
        if (node.isText) return node;
        let { identity } = node.attrs;
        if (node.type.name === "heading" && identity) {
          if (taken.has(identity)) identity = null;
          else taken.add(identity);
        }
        return node.type.create({ ...node.attrs, identity }, release(node.content), node.marks);
      }),
    );
  return new Slice(release(slice.content), slice.openStart, slice.openEnd);
}
