import { memo } from "react";
import { FileQuestion, Trash2, Unlink } from "lucide-react";
import type { MapBounds } from "./map-layout";
import { nodeTitle } from "./maps";
import type { ResolvedMapNode } from "./maps";

export const nodeStatusLabels = {
  attached: "",
  detached: "Missing heading",
  trash: "In Trash",
  outside: "Not in Space",
} as const;

const statusIcons = { detached: Unlink, trash: Trash2, outside: FileQuestion };
const handleSides = ["top", "right", "bottom", "left"] as const;

function nodeStatus(node: ResolvedMapNode): string {
  const match = node.matches[0];
  return match?.likely ? `Is it “${nodeTitle(match)}”?` : nodeStatusLabels[node.status];
}

function ConnectionHandles() {
  return handleSides.map((side) => (
    <span
      key={side}
      className="map-node-handle"
      data-map-handle={side}
      aria-hidden="true"
    />
  ));
}

export const MapContainerFrame = memo(function MapContainerFrame({
  node,
  frame,
  selected,
  focusable,
  targeted,
  highlighted,
  moving,
  contentCount,
  connectionCount,
  parentLabel,
}: {
  node: ResolvedMapNode;
  frame: MapBounds;
  selected: boolean;
  focusable: boolean;
  targeted: boolean;
  highlighted: boolean;
  moving: boolean;
  contentCount: number;
  connectionCount: number;
  parentLabel: string | null;
}) {
  const title = nodeTitle(node);
  const StatusIcon = node.status === "attached" ? null : statusIcons[node.status];
  const status = nodeStatus(node);
  return (
    <div
      className="map-container"
      role="option"
      aria-selected={selected}
      aria-label={[
        title,
        `container with ${contentCount} card${contentCount === 1 ? "" : "s"}`,
        ...(parentLabel ? [`inside ${parentLabel}`] : []),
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
      data-inknb-control={`map.node:${node.id}`}
      style={{
        transform: `translate(${frame.left}px, ${frame.top}px)`,
        width: frame.right - frame.left,
        height: frame.bottom - frame.top,
      }}
    >
      <div className="map-container-header">
        <span className="map-container-title">{title}</span>
        {status && (
          <span className="map-container-status">
            {StatusIcon && <StatusIcon size={12} strokeWidth={1.6} aria-hidden="true" />}
            <span>{status}</span>
          </span>
        )}
      </div>
      <ConnectionHandles />
    </div>
  );
});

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
  parentLabel,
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
  parentLabel: string | null;
  offscreen: boolean;
}) {
  const title = nodeTitle(node);
  const StatusIcon = node.status === "attached" ? null : statusIcons[node.status];
  const status = nodeStatus(node);
  const summary = status ? "" : node.summary.trim();
  const detail = status || context;
  return (
    <div
      className="map-node"
      role="option"
      aria-selected={selected}
      aria-label={[
        title,
        ...(parentLabel ? [`inside ${parentLabel}`] : []),
        `heading in ${context || node.documentTitle}`,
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
      {summary && (
        <span className="map-node-summary" data-single-line={Boolean(detail) || undefined}>
          {summary}
        </span>
      )}
      {detail && (
        <span className="map-node-context">
          {StatusIcon && <StatusIcon size={12} strokeWidth={1.6} aria-hidden="true" />}
          <span>{detail}</span>
        </span>
      )}
      <ConnectionHandles />
    </div>
  );
});
