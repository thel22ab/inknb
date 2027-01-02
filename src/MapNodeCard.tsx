import { memo } from "react";
import { FileQuestion, Trash2, Unlink } from "lucide-react";
import { nodeTitle } from "./maps";
import type { ResolvedMapNode } from "./maps";

export const nodeStatusLabels = {
  attached: "",
  detached: "Missing heading",
  trash: "In Trash",
  outside: "Not in Space",
} as const;

const statusIcons = { detached: Unlink, trash: Trash2, outside: FileQuestion };

export default memo(function MapNodeCard({
  node,
  x,
  y,
  selected,
  focusable,
  targeted,
  highlighted,
  moving,
  connectionCount,
  context,
  offscreen,
}: {
  node: ResolvedMapNode;
  x: number;
  y: number;
  selected: boolean;
  focusable: boolean;
  targeted: boolean;
  highlighted: boolean;
  moving: boolean;
  connectionCount: number;
  context: string;
  offscreen: boolean;
}) {
  const title = nodeTitle(node);
  const StatusIcon = node.status === "attached" ? null : statusIcons[node.status];
  const match = node.matches[0];
  const status = match?.likely
    ? `Is it “${nodeTitle(match)}”?`
    : nodeStatusLabels[node.status];
  return (
    <div
      className="map-node"
      role="option"
      aria-selected={selected}
      aria-label={[
        title,
        `heading in ${context}`,
        `${connectionCount} connection${connectionCount === 1 ? "" : "s"}`,
        ...(status ? [status] : []),
        ...(selected ? ["selected"] : []),
      ].join(", ")}
      title={title}
      tabIndex={focusable ? 0 : -1}
      data-map-node={node.id}
      data-status={node.status}
      data-targeted={targeted || undefined}
      data-highlighted={highlighted || undefined}
      data-moving={moving || undefined}
      data-offscreen={offscreen || undefined}
      data-inknb-control={`map.node:${node.id}`}
      style={{ transform: `translate(${x}px, ${y}px)` }}
    >
      <span className="map-node-title">{title}</span>
      <span className="map-node-context">
        {StatusIcon && <StatusIcon size={12} strokeWidth={1.6} aria-hidden="true" />}
        <span>{status || context}</span>
      </span>
      {(["top", "right", "bottom", "left"] as const).map((side) => (
        <span
          key={side}
          className="map-node-handle"
          data-map-handle={side}
          aria-hidden="true"
        />
      ))}
    </div>
  );
});
