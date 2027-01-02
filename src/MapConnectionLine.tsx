import { memo } from "react";

export const MapConnectionLine = memo(function MapConnectionLine({
  identity,
  path,
  arrows,
  selected,
  dimmed,
  highlighted,
}: {
  identity: string;
  path: string;
  arrows: string;
  selected: boolean;
  dimmed: boolean;
  highlighted: boolean;
}) {
  return (
    <g
      className="map-connection"
      data-selected={selected || undefined}
      data-dimmed={dimmed || undefined}
      data-highlighted={highlighted || undefined}
    >
      <path className="map-connection-target" d={path} data-map-connection={identity} />
      <path className="map-connection-line" d={path} />
      {arrows && <path className="map-connection-arrow" d={arrows} />}
    </g>
  );
});

export const MapConnectionLabel = memo(function MapConnectionLabel({
  identity,
  label,
  x,
  y,
  selected,
  dimmed,
  highlighted,
}: {
  identity: string;
  label: string;
  x: number;
  y: number;
  selected: boolean;
  dimmed: boolean;
  highlighted: boolean;
}) {
  return (
    <span
      className="map-connection-label"
      title={label}
      data-map-connection={identity}
      data-selected={selected || undefined}
      data-dimmed={dimmed || undefined}
      data-highlighted={highlighted || undefined}
      style={{ transform: `translate(${x}px, ${y}px) translate(-50%, -50%)` }}
    >
      {label}
    </span>
  );
});
