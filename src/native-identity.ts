import type { Node as DocumentNode } from "prosemirror-model";
import { semanticSignature } from "./native-schema";

export interface IdentityEntry {
  node: DocumentNode;
  from: number;
}

interface HeadingContext extends IdentityEntry {
  title: string;
  level: number;
  body: string;
  next: string;
  previous: string;
}

function headingContexts(entries: IdentityEntry[]): HeadingContext[] {
  const headings: HeadingContext[] = [];
  let previous = "";
  for (const entry of entries) {
    const { node } = entry;
    if (node.type.name === "heading") {
      headings.push({
        ...entry,
        title: node.textContent,
        level: Number(node.attrs.level),
        body: "",
        next: "",
        previous,
      });
      previous = node.textContent;
      continue;
    }
    if (!node.isTextblock && !(node.isBlock && node.isLeaf)) continue;
    const text = node.isLeaf ? semanticSignature(node) : node.textContent;
    if (!text) continue;
    previous = text;
    const heading = headings.at(-1);
    if (!heading) continue;
    heading.next ||= text;
    heading.body += `${text}\n`;
  }
  return headings;
}

function words(text: string): Set<string> {
  return new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

export function textSimilarity(first: string, second: string): number {
  if (first === second) return 1;
  const left = words(first);
  const right = words(second);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.max(left.size, right.size);
}

function groupByTitle(headings: HeadingContext[]): Map<string, HeadingContext[]> {
  const groups = new Map<string, HeadingContext[]>();
  for (const heading of headings)
    groups.set(heading.title, [...(groups.get(heading.title) ?? []), heading]);
  return groups;
}

function renameScore(
  heading: HeadingContext,
  candidate: HeadingContext,
): number {
  if (!heading.body && !candidate.body)
    return Math.abs(heading.from - candidate.from) <= 1 ? 1 : 0;
  const body = textSimilarity(heading.body, candidate.body);
  const title = textSimilarity(heading.title, candidate.title);
  return body > 0.5 || title >= 0.5 ? Math.max(body, title) : 0;
}

export function matchHeadings(
  previous: IdentityEntry[],
  next: IdentityEntry[],
): Map<DocumentNode, DocumentNode> {
  const before = headingContexts(previous);
  const after = headingContexts(next);
  const matches = new Map<DocumentNode, DocumentNode>();
  const used = new Set<DocumentNode>();
  const accept = (heading: HeadingContext, candidate: HeadingContext) => {
    matches.set(heading.node, candidate.node);
    used.add(candidate.node);
  };
  const open = (headings: HeadingContext[]) =>
    headings.filter((heading) => !matches.has(heading.node));
  const available = (headings: HeadingContext[]) =>
    headings.filter((heading) => !used.has(heading.node));
  const pairUnique = (
    headings: HeadingContext[],
    candidates: HeadingContext[],
    same: (heading: HeadingContext, candidate: HeadingContext) => boolean,
  ) => {
    for (const heading of open(headings)) {
      const options = available(candidates).filter((candidate) => same(heading, candidate));
      if (options.length !== 1) continue;
      if (open(headings).filter((other) => same(other, options[0])).length === 1)
        accept(heading, options[0]);
    }
  };
  const titles = groupByTitle(before);
  for (const [title, headings] of groupByTitle(after)) {
    const candidates = titles.get(title) ?? [];
    if (headings.length === 1 && candidates.length === 1) {
      accept(headings[0], candidates[0]);
      continue;
    }
    if (!candidates.length) continue;
    const unchanged =
      headings.length === candidates.length &&
      headings.every((heading, index) =>
        heading.body === candidates[index].body && heading.level === candidates[index].level,
      );
    if (unchanged) {
      headings.forEach((heading, index) => accept(heading, candidates[index]));
      continue;
    }
    pairUnique(headings, candidates, (heading, candidate) =>
      Boolean(heading.body) && heading.body === candidate.body && heading.level === candidate.level && heading.previous === candidate.previous);
    pairUnique(headings, candidates, (heading, candidate) =>
      Boolean(heading.body) && heading.body === candidate.body);
    pairUnique(headings, candidates, (heading, candidate) =>
      Boolean(heading.next) && heading.next === candidate.next);
    if (headings.length === candidates.length)
      pairUnique(headings, candidates, (heading, candidate) =>
        heading.level === candidate.level && Math.abs(heading.from - candidate.from) <= 1);
  }
  const unmatched = open(after).filter((heading) => !titles.has(heading.title));
  const remaining = available(before).filter(
    (candidate) => !after.some((heading) => heading.title === candidate.title),
  );
  pairUnique(unmatched, remaining, (heading, candidate) =>
    Boolean(heading.body) && heading.body === candidate.body);
  const order = new Map(before.map((heading, index) => [heading.node, index]));
  const segment = (index: number): HeadingContext[] => {
    let start = -1;
    let end = before.length;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const match = matches.get(after[cursor].node);
      if (match) { start = order.get(match)!; break; }
    }
    for (let cursor = index + 1; cursor < after.length; cursor += 1) {
      const match = matches.get(after[cursor].node);
      if (match) { end = order.get(match)!; break; }
    }
    return before.slice(start + 1, Math.max(start + 1, end)).filter((heading) => remaining.includes(heading) && !used.has(heading.node));
  };
  for (const [index, heading] of after.entries()) {
    if (matches.has(heading.node) || !unmatched.includes(heading)) continue;
    const scores = segment(index)
      .map((candidate) => ({
        candidate,
        score: renameScore(heading, candidate),
      }))
      .filter((option) => option.score > 0)
      .sort((first, second) => second.score - first.score);
    if (!scores.length || scores[1]?.score === scores[0].score) continue;
    const { candidate, score } = scores[0];
    const contested = after.some((other, position) =>
      other !== heading && !matches.has(other.node) && unmatched.includes(other) &&
      segment(position).includes(candidate) &&
      renameScore(other, candidate) >= score);
    if (!contested) accept(heading, candidate);
  }
  return matches;
}

function textblocksByText(entries: IdentityEntry[], excluded: Set<DocumentNode>) {
  const groups = new Map<string, DocumentNode[]>();
  for (const { node } of entries) {
    const text = node.textContent;
    if (!node.isTextblock || !text || excluded.has(node)) continue;
    groups.set(text, [...(groups.get(text) ?? []), node]);
  }
  return groups;
}

function matchChangedRoles(
  previous: IdentityEntry[],
  next: IdentityEntry[],
  headings: Map<DocumentNode, DocumentNode>,
): [DocumentNode, DocumentNode][] {
  const before = textblocksByText(previous, new Set(headings.values()));
  return [...textblocksByText(next, new Set(headings.keys()))].flatMap(
    ([text, nodes]): [DocumentNode, DocumentNode][] => {
      const candidates = before.get(text) ?? [];
      const [node] = nodes;
      const [candidate] = candidates;
      return nodes.length === 1 &&
        candidates.length === 1 &&
        (node.type.name === "heading") !== (candidate.type.name === "heading")
        ? [[node, candidate]]
        : [];
    },
  );
}

export function matchIdentities(
  previous: IdentityEntry[],
  next: IdentityEntry[],
): Map<DocumentNode, DocumentNode> {
  const matches = matchHeadings(previous, next);
  const used = new Set(matches.values());
  for (const [node, candidate] of matchChangedRoles(previous, next, matches)) {
    matches.set(node, candidate);
    used.add(candidate);
  }
  const signatures = new Map<string, IdentityEntry[]>();
  for (const entry of previous) {
    if (entry.node.type.name === "heading") continue;
    const signature = semanticSignature(entry.node);
    const group = signatures.get(signature);
    if (group) group.push(entry);
    else signatures.set(signature, [entry]);
  }
  for (const group of signatures.values()) group.reverse();
  const pairDescendants = (node: DocumentNode, candidate: DocumentNode) => {
    const descendants: DocumentNode[] = [];
    candidate.descendants((child) => { if (!child.isText) descendants.push(child); });
    let index = 0;
    node.descendants((child) => {
      if (child.isText) return;
      const match = descendants[index];
      index += 1;
      if (!match || match.type !== child.type || child.type.name === "heading" || matches.has(child) || used.has(match)) return;
      matches.set(child, match);
      used.add(match);
    });
  };
  for (const { node } of next) {
    if (node.type.name === "heading" || matches.has(node)) continue;
    const group = signatures.get(semanticSignature(node));
    while (group?.length && used.has(group.at(-1)!.node)) group.pop();
    const match = group?.pop()?.node;
    if (!match) continue;
    matches.set(node, match);
    used.add(match);
    pairDescendants(node, match);
  }
  const positions = previous
    .filter((entry) => !used.has(entry.node) && entry.node.type.name !== "heading")
    .sort((first, second) => first.from - second.from);
  for (const { node, from } of next) {
    if (matches.has(node) || node.type.name === "heading") continue;
    let lower = 0;
    let upper = positions.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (positions[middle].from < from - 1) lower = middle + 1;
      else upper = middle;
    }
    for (let index = lower; index < positions.length && positions[index].from <= from + 1; index += 1) {
      const candidate = positions[index].node;
      if (candidate.type !== node.type || used.has(candidate)) continue;
      matches.set(node, candidate);
      used.add(candidate);
      break;
    }
  }
  return matches;
}
