import type { Node as DocumentNode } from "prosemirror-model";
import { ChangeSet, Text } from "@codemirror/state";
import { importDocument, projectDocument } from "./native-document";
import { matchIdentities } from "./native-identity";
import type { IdentityEntry } from "./native-identity";
import { semanticSignature } from "./native-schema";
import type { SourceFormat } from "./native-schema";
import { sourcePosition } from "./native-source";
import type { SourceProjection } from "./native-source";
import type { TextChange } from "./domain";

export function projectSourceChanges(
  document: DocumentNode,
  projection: SourceProjection,
  edits: TextChange[],
  format?: SourceFormat,
): DocumentNode {
  const changes = ChangeSet.of(edits, projection.text.length);
  const source = changes.apply(Text.of(projection.text.split("\n"))).toString();
  const next = importDocument(source, format ?? document.attrs.format);
  const previous: IdentityEntry[] = [];
  document.descendants((node, position) => {
    if (!node.isText)
      previous.push({
        node,
        from: changes.mapPos(sourcePosition(projection, position), -1),
      });
  });
  const imported = projectDocument(next);
  const entries: IdentityEntry[] = [];
  next.descendants((node, position) => {
    if (!node.isText)
      entries.push({ node, from: sourcePosition(imported, position) });
  });
  const matches = matchIdentities(previous, entries);
  const retained = (node: DocumentNode, match: DocumentNode): boolean => {
    if (node.isText) return true;
    if (matches.get(node) !== match || node.childCount !== match.childCount) return false;
    for (let index = 0; index < node.childCount; index += 1)
      if (!retained(node.child(index), match.child(index))) return false;
    return true;
  };
  const rebuild = (node: DocumentNode): DocumentNode => {
    if (node.isText) return node;
    const match = matches.get(node);
    if (
      match &&
      semanticSignature(match) === semanticSignature(node) &&
      JSON.stringify({ ...match.attrs, identity: null, signature: null }) ===
        JSON.stringify({ ...node.attrs, identity: null, signature: null }) &&
      retained(node, match)
    )
      return match;
    const children: DocumentNode[] = [];
    node.forEach((child) => children.push(rebuild(child)));
    return node.type.create(
      { ...node.attrs, identity: match?.attrs.identity ?? node.attrs.identity },
      children,
      node.marks,
    );
  };
  return rebuild(next);
}
