import { TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import {
  chainCommands,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { canJoin, liftTarget } from "prosemirror-transform";
import type { Attrs, NodeType } from "prosemirror-model";
import { nativeSchema } from "./native-schema";
import catalog from "./shortcuts.json";

const { nodes, marks } = nativeSchema;

export function insideTable(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1)
    if ($from.node(depth).type.spec.tableRole) return true;
  return false;
}

export function flattenHeadingBreaks(transaction: Transaction): Transaction {
  if (transaction.doc.attrs.format !== "markdown") return transaction;
  const breaks: { from: number; to: number }[] = [];
  const { $from, $to } = transaction.selection;
  transaction.doc.nodesBetween(
    $from.start(),
    $to.end(),
    (node, position, parent) => {
      if (!node.isText || parent?.type !== nodes.heading) return;
      for (const match of node.text!.matchAll(/[ \t]*(?:\r\n?|\n)[ \t]*/g))
        breaks.push({
          from: position + match.index,
          to: position + match.index + match[0].length,
        });
    },
  );
  for (const range of breaks.reverse())
    transaction.insertText(" ", range.from, range.to);
  return transaction;
}

export function joinAdjacentLists(
  transaction: Transaction,
  type: NodeType,
): Transaction {
  const { $from } = transaction.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type !== type) continue;
    for (const position of [$from.after(depth), $from.before(depth)]) {
      const boundary = transaction.doc.resolve(position);
      if (
        boundary.nodeBefore?.type === type &&
        boundary.nodeAfter?.type === type &&
        canJoin(transaction.doc, position)
      )
        transaction.join(position);
    }
    break;
  }
  return transaction;
}

function structural(command: Command): Command {
  return (state, dispatch, view) => {
    const { format } = state.doc.attrs;
    if (format === "text" || (format === "markdown" && insideTable(state)))
      return false;
    return command(state, dispatch, view);
  };
}

export function convertBlock(type: NodeType, attributes?: Attrs): Command {
  const applicable = setBlockType(type, attributes);
  return (state, dispatch) => {
    if (!applicable(state)) return false;
    if (dispatch) {
      const transaction = state.tr;
      for (const range of state.selection.ranges)
        transaction.setBlockType(range.$from.pos, range.$to.pos, type, (node) => ({
          ...attributes,
          identity: node.attrs.identity,
        }));
      dispatch(transaction.scrollIntoView());
    }
    return true;
  };
}

function headingCommand(level: number): Command {
  const command = convertBlock(nodes.heading, { level });
  return structural(
    (state, dispatch, view) =>
      !(level > 4 && state.doc.attrs.format === "latex") &&
      command(
        state,
        dispatch &&
          ((transaction) => dispatch(flattenHeadingBreaks(transaction))),
        view,
      ),
  );
}

function listCommand(type: NodeType): Command {
  return structural((state, dispatch, view) => {
    const { $from, $to } = state.selection;
    const range = $from.blockRange(
      $to,
      (node) =>
        node.type === nodes.bullet_list || node.type === nodes.ordered_list,
    );
    if (range) {
      if (range.parent.type === type)
        return liftListItem(nodes.list_item)(state, dispatch, view);
      if (dispatch) {
        const transaction = state.tr.setNodeMarkup(
          $from.before(range.depth),
          type,
          { identity: range.parent.attrs.identity },
        );
        dispatch(joinAdjacentLists(transaction, type).scrollIntoView());
      }
      return true;
    }
    return wrapInList(type)(
      state,
      dispatch &&
        ((transaction) => dispatch(joinAdjacentLists(transaction, type))),
      view,
    );
  });
}

const toggleQuote: Command = (state, dispatch, view) => {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (node) => node.type === nodes.blockquote);
  if (!range) return wrapIn(nodes.blockquote)(state, dispatch, view);
  const target = liftTarget(range);
  if (target === null) return lift(state, dispatch, view);
  if (dispatch) dispatch(state.tr.lift(range, target).scrollIntoView());
  return true;
};

const codeBlockToParagraphs: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  if ($from.parent.type !== nodes.code_block || $from.parent !== $to.parent)
    return false;
  const lines = $from.parent.textContent
    .split("\n")
    .map((line) => line.replace(/\t/g, "  "))
    .filter((line) => line.trim());
  const paragraphs = (lines.length ? lines : [""]).map((line, index) =>
    nodes.paragraph.create(
      index ? null : { identity: $from.parent.attrs.identity },
      line ? nativeSchema.text(line) : null,
    ),
  );
  if (dispatch) {
    const start = $from.before();
    const transaction = state.tr.replaceWith(start, $from.after(), paragraphs);
    dispatch(
      transaction
        .setSelection(
          TextSelection.create(
            transaction.doc,
            start + 1 + (paragraphs[0]?.content.size ?? 0),
          ),
        )
        .scrollIntoView(),
    );
  }
  return true;
};

export function linkRange(
  state: EditorState,
): { from: number; to: number; href: string } | null {
  const { from, to, empty, $from } = state.selection;
  if (!empty) {
    let href = "";
    state.doc.nodesBetween(from, to, (node) => {
      const link = marks.link.isInSet(node.marks);
      if (link && !href) href = String(link.attrs.href);
    });
    return { from, to, href };
  }
  const link = marks.link.isInSet($from.marks());
  if (!link) return null;
  let start = from;
  let end = from;
  let offset = $from.start();
  let run: { from: number; to: number } | null = null;
  $from.parent.forEach((node) => {
    const next = offset + node.nodeSize;
    if (link.isInSet(node.marks)) {
      run = run ? { from: run.from, to: next } : { from: offset, to: next };
      if (run.from <= from && run.to >= from) {
        start = run.from;
        end = run.to;
      }
    } else run = null;
    offset = next;
  });
  return { from: start, to: end, href: String(link.attrs.href) };
}

export function normalizeLinkTarget(value: string): string {
  const target = value.trim().replace(/\s/g, "%20");
  return /^www\./i.test(target) ? `https://${target}` : target;
}

export function setLink(value: string): Command {
  const href = normalizeLinkTarget(value);
  return (state, dispatch) => {
    const range = linkRange(state);
    if (!range && !href) return false;
    if (!dispatch) return true;
    const transaction = state.tr;
    if (range) {
      transaction.removeMark(range.from, range.to, marks.link);
      if (href)
        transaction.addMark(range.from, range.to, marks.link.create({ href }));
    } else {
      const active = state.storedMarks ?? state.selection.$from.marks();
      transaction.replaceSelectionWith(
        nativeSchema.text(href, marks.link.create({ href }).addToSet(active)),
        false,
      );
    }
    dispatch(transaction.scrollIntoView());
    return true;
  };
}

export const editLinkEvent = "inknb-edit-link";

const editLink: Command = (state, dispatch) => {
  if (state.doc.attrs.format === "text" || !toggleMark(marks.link)(state))
    return false;
  if (dispatch) window.dispatchEvent(new Event(editLinkEvent));
  return true;
};

export const formattingCommands: Record<string, Command> = {
  "editor.bold": toggleMark(marks.strong),
  "editor.italic": toggleMark(marks.em),
  "editor.underline": toggleMark(marks.underline),
  "editor.strikethrough": toggleMark(marks.strike),
  "editor.code": toggleMark(marks.code),
  "editor.link": editLink,
  "editor.paragraph": chainCommands(
    codeBlockToParagraphs,
    convertBlock(nodes.paragraph),
  ),
  ...Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [
      `editor.heading-${index + 1}`,
      headingCommand(index + 1),
    ]),
  ),
  "editor.bullet-list": listCommand(nodes.bullet_list),
  "editor.ordered-list": listCommand(nodes.ordered_list),
  "editor.quote": structural(toggleQuote),
  "editor.code-block": structural(
    chainCommands(
      codeBlockToParagraphs,
      (state, dispatch, view) =>
        state.doc.attrs.format !== "latex" &&
        convertBlock(nodes.code_block)(state, dispatch, view),
    ),
  ),
};

export const formattingEntries = catalog.filter((command) =>
  Object.hasOwn(formattingCommands, command.id),
);
