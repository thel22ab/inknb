import type { MouseEvent } from "react";
import { showContextMenu } from "./context-menu";
import { workspace } from "./window-workspace";

interface HeadingReference {
  documentId: string;
  headingId: string;
}

export function headingMenu(heading: HeadingReference) {
  return {
    text: "Add to map",
    actions: [
      ...workspace.getSnapshot().maps.map((map) => ({
        text: map.title,
        action: async () => {
          await workspace.mapAction(map.id, { kind: "add-headings", headings: [heading] });
        },
      })),
      {
        text: "New map…",
        action: async () => {
          await workspace.newMap([heading]);
        },
      },
    ],
  };
}

export function showHeadingMenu(
  event: MouseEvent<HTMLElement>,
  heading: HeadingReference,
): void {
  event.preventDefault();
  event.stopPropagation();
  const bounds = event.currentTarget.getBoundingClientRect();
  const keyboard = event.clientX === 0 && event.clientY === 0;
  void showContextMenu({
    left: keyboard ? bounds.left : event.clientX,
    top: keyboard ? bounds.bottom : event.clientY,
    copy: false,
    submenus: [headingMenu(heading)],
  }).catch((error) => workspace.fail(error));
}
