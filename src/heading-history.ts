import { z } from "zod";
import { textSimilarity } from "./native-identity";

const wordLimit = 64;
const traceLimit = 8;
const matchLimit = 3;

export const headingTraceSchema = z.object({
  title: z.string(),
  level: z.number().int().min(1).max(6),
  parent: z.string().nullable(),
  previous: z.string().nullable(),
  next: z.string().nullable(),
  body: z.string(),
  words: z.array(z.number().int().nonnegative()).max(wordLimit),
});

export type HeadingTrace = z.infer<typeof headingTraceSchema>;

export interface TracedHeading {
  documentId: string;
  headingId: string;
  trace: HeadingTrace;
}

export interface RankedHeading {
  heading: TracedHeading;
  likely: boolean;
}

export function textFingerprint(text: string): string {
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  return `${(high >>> 0).toString(16)}${(low >>> 0).toString(16)}:${text.length}`;
}

function wordHash(word: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < word.length; index += 1)
    hash = Math.imul(hash ^ word.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}

function wordSample(text: string): number[] {
  const words = new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  return [...words]
    .map(wordHash)
    .sort((first, second) => first - second)
    .slice(0, wordLimit);
}

interface ContentNode {
  type?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown>;
  content?: unknown;
}

interface Section {
  identity: string;
  title: string;
  level: number;
  parent: string | null;
  body: string;
}

const traceCache = new WeakMap<object, Map<string, HeadingTrace>>();

function plainText(node: ContentNode): string {
  if (typeof node.text === "string") return node.text;
  return Array.isArray(node.content)
    ? node.content.map((child) => plainText(child as ContentNode)).join("")
    : "";
}

export function headingTraces(content: unknown): Map<string, HeadingTrace> {
  if (!content || typeof content !== "object") return new Map();
  const saved = traceCache.get(content);
  if (saved) return saved;
  const sections: Section[] = [];
  const ancestors: Section[] = [];
  const visit = (node: ContentNode): void => {
    if (node.type === "heading" && typeof node.attrs?.identity === "string") {
      const level = Number(node.attrs.level);
      while (ancestors.length && ancestors.at(-1)!.level >= level) ancestors.pop();
      const section = {
        identity: node.attrs.identity,
        title: plainText(node),
        level,
        parent: ancestors.at(-1)?.title ?? null,
        body: "",
      };
      sections.push(section);
      ancestors.push(section);
      return;
    }
    const section = sections.at(-1);
    if (section) {
      for (const value of [node.text, node.attrs?.value, node.attrs?.src])
        if (typeof value === "string") section.body += value;
    }
    if (Array.isArray(node.content)) {
      node.content.forEach((child) => visit(child as ContentNode));
      const current = sections.at(-1);
      if (current?.body && !current.body.endsWith("\n")) current.body += "\n";
    }
  };
  visit(content as ContentNode);
  const traces = new Map(
    sections.map((section, index) => {
      const body = section.body.trim();
      return [
        section.identity,
        {
          title: section.title,
          level: section.level,
          parent: section.parent,
          previous: sections[index - 1]?.title ?? null,
          next: sections[index + 1]?.title ?? null,
          body: body ? textFingerprint(body) : "",
          words: wordSample(body),
        },
      ];
    }),
  );
  traceCache.set(content, traces);
  return traces;
}

function sampleSimilarity(first: readonly number[], second: readonly number[]): number {
  if (!first.length || !second.length) return 0;
  const union = [...new Set([...first, ...second])]
    .sort((left, right) => left - right)
    .slice(0, wordLimit);
  const left = new Set(first);
  const right = new Set(second);
  return union.filter((word) => left.has(word) && right.has(word)).length / union.length;
}

function sameVersion(first: HeadingTrace, second: HeadingTrace): boolean {
  return (
    first.title === second.title &&
    first.level === second.level &&
    first.parent === second.parent &&
    (first.body === second.body || sampleSimilarity(first.words, second.words) >= 0.8)
  );
}

export function rememberHeading(
  history: readonly HeadingTrace[],
  trace: HeadingTrace,
): HeadingTrace[] {
  const latest = history.at(-1);
  if (latest && JSON.stringify(latest) === JSON.stringify(trace)) return history as HeadingTrace[];
  const earlier = latest && sameVersion(latest, trace) ? history.slice(0, -1) : history;
  return [...earlier, trace].slice(-traceLimit);
}

function signature(trace: HeadingTrace): string {
  return JSON.stringify([trace.title, trace.level, trace.parent, trace.body]);
}

export function returningHeading(
  node: { documentId: string; headingId: string },
  history: readonly HeadingTrace[],
  headings: readonly TracedHeading[],
): TracedHeading | null {
  const latest = history.at(-1);
  if (!latest) return null;
  const remembered = new Set(
    history.filter((trace) => trace.body || trace === latest).map(signature),
  );
  const moved = headings.filter(
    (heading) =>
      heading.headingId === node.headingId &&
      history.some(
        (trace) => trace.title === heading.trace.title && trace.body === heading.trace.body,
      ),
  );
  if (moved.length) return moved.length === 1 ? moved[0] : null;
  const returned = headings.filter(
    (heading) =>
      heading.documentId === node.documentId && remembered.has(signature(heading.trace)),
  );
  return returned.length === 1 ? returned[0] : null;
}

export function rankHeadings(
  node: { documentId: string; headingId: string },
  history: readonly HeadingTrace[],
  headings: readonly TracedHeading[],
): RankedHeading[] {
  const ranked = headings
    .map((heading) => {
      const candidate = heading.trace;
      const local = heading.documentId === node.documentId;
      let score = 0;
      let convincing = heading.headingId === node.headingId;
      for (const trace of history) {
        const title = textSimilarity(trace.title, candidate.title);
        const body = sampleSimilarity(trace.words, candidate.words);
        const samePlace =
          local &&
          (trace.previous !== null || trace.next !== null) &&
          trace.previous === candidate.previous &&
          trace.next === candidate.next;
        if (title < 0.5 && body < 0.35 && !samePlace) continue;
        convincing ||=
          title >= 0.5 ||
          body >= 0.5 ||
          (samePlace && trace.previous !== null && trace.next !== null);
        score = Math.max(
          score,
          Math.max(title, body) * 0.8 +
            Math.min(title, body) * 0.2 +
            (samePlace ? 0.3 : 0) +
            (local ? 0.1 : 0) +
            (trace.level === candidate.level ? 0.05 : 0) +
            (trace.parent === candidate.parent ? 0.05 : 0),
        );
      }
      if (heading.headingId === node.headingId) score += 1;
      return { heading, score, convincing };
    })
    .filter((option) => option.score > 0)
    .sort((first, second) => second.score - first.score);
  const shown = ranked.slice(0, matchLimit);
  const local = ranked.find((option) => option.heading.documentId === node.documentId);
  if (local && !shown.includes(local)) shown[shown.length - 1] = local;
  return shown.map(({ heading, score, convincing }, index) => ({
    heading,
    likely: index === 0 && convincing && score - (shown[1]?.score ?? 0) >= 0.15,
  }));
}
