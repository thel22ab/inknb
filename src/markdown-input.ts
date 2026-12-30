import { InputRule, inputRules } from "prosemirror-inputrules";
import { TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import { findWrapping } from "prosemirror-transform";
import type { Attrs, NodeType } from "prosemirror-model";
import { Fragment } from "prosemirror-model";
import {
  flattenHeadingBreaks,
  insideTable,
  joinAdjacentLists,
} from "./editor-commands";
import { nativeSchema } from "./native-schema";

const { nodes } = nativeSchema;

function acceptsMarkdown(state: EditorState): boolean {
  return state.doc.attrs.format === "markdown" && !insideTable(state);
}

function assignIdentities(transaction: Transaction): Transaction {
  const used = new Set<string>();
  const missing: number[] = [];
  transaction.doc.descendants((node, position) => {
    if (node.isText) return;
    const { identity } = node.attrs;
    if (typeof identity === "string" && !used.has(identity)) used.add(identity);
    else missing.push(position);
  });
  for (const position of missing)
    transaction.setNodeAttribute(position, "identity", crypto.randomUUID());
  return transaction;
}

function markdownRule(
  pattern: RegExp,
  apply: (
    state: EditorState,
    match: RegExpMatchArray,
    start: number,
    end: number,
  ) => Transaction | null,
): InputRule {
  return new InputRule(
    pattern,
    (state, match, start, end) => {
      if (!acceptsMarkdown(state)) return null;
      const transaction = apply(state, match, start, end);
      return transaction && assignIdentities(transaction);
    },
    { inCodeMark: false },
  );
}

function wrapBlock(
  state: EditorState,
  start: number,
  end: number,
  type: NodeType,
  attributes?: Attrs,
): Transaction | null {
  const transaction = state.tr.delete(start, end);
  const range = transaction.doc.resolve(start).blockRange();
  const wrapping = range && findWrapping(range, type, attributes);
  if (!wrapping) return null;
  transaction.wrap(range, wrapping);
  return type === nodes.blockquote
    ? transaction
    : joinAdjacentLists(transaction, type);
}

function changeBlock(
  state: EditorState,
  start: number,
  end: number,
  type: NodeType,
  attributes: Attrs,
): Transaction | null {
  const position = state.doc.resolve(start);
  if (
    !position
      .node(-1)
      .canReplaceWith(position.index(-1), position.indexAfter(-1), type)
  )
    return null;
  return state.tr.delete(start, end).setBlockType(start, start, type, {
    ...attributes,
    identity: position.parent.attrs.identity,
  });
}

function insertRule(
  state: EditorState,
  start: number,
  end: number,
): Transaction | null {
  const position = state.doc.resolve(start);
  const { parent } = position;
  if (parent.type !== nodes.paragraph) return null;
  const container = position.node(-1);
  const index = position.index(-1);
  const replacement = Fragment.from([
    nodes.horizontal_rule.create(),
    parent.copy(parent.content.cut(end - position.start())),
  ]);
  if (!container.canReplace(index, index + 1, replacement)) return null;
  const before = position.before();
  const transaction = state.tr.replaceWith(
    before,
    position.after(),
    replacement,
  );
  return transaction
    .setSelection(TextSelection.create(transaction.doc, before + 2))
    .scrollIntoView();
}

export const openCodeFence: Command = (state, dispatch) => {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.$cursor) return false;
  const { $cursor } = selection;
  const match = /^```([\w+#.-]*)$/.exec($cursor.parent.textContent);
  if (
    !match ||
    !acceptsMarkdown(state) ||
    $cursor.parent.type !== nodes.paragraph ||
    $cursor.parentOffset !== $cursor.parent.content.size
  )
    return false;
  const transaction = changeBlock(
    state,
    $cursor.start(),
    $cursor.end(),
    nodes.code_block,
    { params: match[1] },
  );
  if (!transaction) return false;
  dispatch?.(transaction.scrollIntoView());
  return true;
};

export const markdownInputRules = () =>
  inputRules({
    rules: [
      markdownRule(/^(#{1,6})\s$/, (state, match, start, end) => {
        const transaction = changeBlock(state, start, end, nodes.heading, {
          level: match[1].length,
        });
        return transaction && flattenHeadingBreaks(transaction);
      }),
      markdownRule(/^[-+*]\s$/, (state, _match, start, end) =>
        wrapBlock(state, start, end, nodes.bullet_list),
      ),
      markdownRule(/^(\d{1,3})[.)]\s$/, (state, match, start, end) =>
        wrapBlock(state, start, end, nodes.ordered_list, {
          order: Number(match[1]),
        }),
      ),
      markdownRule(/^>\s$/, (state, _match, start, end) =>
        wrapBlock(state, start, end, nodes.blockquote),
      ),
      markdownRule(/^```([\w+#.-]*)\s$/, (state, match, start, end) =>
        changeBlock(state, start, end, nodes.code_block, { params: match[1] }),
      ),
      markdownRule(/^(?:---|—-|–-)$/, (state, _match, start, end) =>
        insertRule(state, start, end),
      ),
    ],
  });
