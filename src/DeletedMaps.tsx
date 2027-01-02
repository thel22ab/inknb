import { useSyncExternalStore } from "react";
import SearchPanel from "./SearchPanel";
import { workspace } from "./window-workspace";

export default function DeletedMaps() {
  const library = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <SearchPanel
      open={library.commandSurface === "map-trash"}
      title="Restore deleted map"
      placeholder="Search deleted maps…"
      empty="There are no deleted maps in this Space."
      options={library.deletedMaps.map((map) => ({
        id: map.id,
        label: map.title,
        detail: `Deleted ${time.format(new Date(map.deletedAt))}`,
        select: async () => {
          await workspace.mapAction(map.id, { kind: "restore" });
          await workspace.openMap(map.id);
        },
      }))}
      onClose={() => workspace.update({ commandSurface: null })}
    />
  );
}
