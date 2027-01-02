import { beforeEach, describe, expect, test, vi } from "vitest";
import { MapStore } from "./map-store";
import type { MapLibrary } from "./map-store";
import { captureDocument, importDocument, projectDocument } from "./native-document";
import type { NativeDocument } from "./native-schema";

const disk = vi.hoisted(() => ({
  maps: new Map<string, unknown>(),
  histories: new Map<string, string>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, parameters: Record<string, never>) => {
    if (command === "read_maps")
      return { maps: structuredClone([...disk.maps.values()]), unreadable: [] };
    if (command === "store_map") {
      const map = parameters.map as unknown as { id: string };
      disk.maps.set(map.id, structuredClone(map));
    }
    if (command === "read_map_history") return disk.histories.get(parameters.mapId) ?? "";
    if (command === "append_map_history")
      disk.histories.set(
        parameters.mapId,
        `${disk.histories.get(parameters.mapId) ?? ""}\n${JSON.stringify(parameters.record)}`,
      );
    return null;
  },
}));

const spaceId = crypto.randomUUID();
const gardenId = crypto.randomUUID();
const shedId = crypto.randomUUID();
const agentId = "agent";
const original = [
  "# Garden",
  "## Soil",
  "Compost and clay mix well in the lower beds.",
  "## Water",
  "Rain barrels collect water from the shed roof.",
  "## Light",
  "The south wall gets sun until late evening.",
].join("\n\n");

interface Source {
  source: string;
  content: NativeDocument["content"];
}

function read(source: string): Source {
  const document = importDocument(source, "markdown");
  return { source, content: captureDocument(document, projectDocument(document).text).content };
}

function headingId(source: Source, title: string): string {
  const find = (value: unknown): string | null => {
    const node = value as {
      type?: string;
      attrs?: { identity?: string };
      content?: { text?: string }[];
    };
    if (node.type === "heading" && node.content?.[0]?.text === title) return node.attrs!.identity!;
    for (const child of node.content ?? []) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  return find(source.content)!;
}

function edited(source: Source, change: (content: Record<string, any>) => void): Source {
  const content = structuredClone(source.content) as Record<string, any>;
  change(content);
  return { source: source.source, content };
}

let documents: Map<string, Source>;
let agentEdits: boolean;

const library: MapLibrary = {
  document: (documentId) => {
    const document = documents.get(documentId);
    return document ? { title: "Garden", deletionId: null, content: document.content } : null;
  },
  spaceDocuments: () => [...documents.keys()],
  spaces: () => [spaceId],
  agentEdits: () => agentEdits,
  agentName: (id) => (id === agentId ? "Fern" : null),
  fail: (error) => {
    throw error;
  },
};

beforeEach(() => {
  disk.maps.clear();
  disk.histories.clear();
  documents = new Map([[gardenId, read(original)]]);
  agentEdits = true;
});

async function store(): Promise<MapStore> {
  const maps = new MapStore(library);
  await maps.initialize();
  return maps;
}

async function gardenMap(maps: MapStore, titles = ["Soil", "Water"]) {
  const source = documents.get(gardenId)!;
  const map = await maps.create(spaceId, "Plan");
  await maps.act(map.id, {
    kind: "add-headings",
    headings: titles.map((title) => ({ documentId: gardenId, headingId: headingId(source, title) })),
  });
  return map.id;
}

function titles(maps: MapStore, mapId: string) {
  return maps
    .snapshot(mapId)
    .nodes.map((node) => node.title)
    .sort();
}

function node(maps: MapStore, mapId: string, title: string) {
  return maps.snapshot(mapId).nodes.find((candidate) => candidate.title === title)!;
}

describe("agent access", () => {
  const request = () => ({
    title: "Agent map",
    nodes: [{ documentId: gardenId, headingId: headingId(documents.get(gardenId)!, "Soil") }],
  });

  test("refuses a new map when agent edits are off", async () => {
    agentEdits = false;
    const maps = await store();
    await expect(maps.control("map_create", request(), spaceId, agentId)).rejects.toThrow(
      "not allowed",
    );
    expect(disk.maps.size).toBe(0);
  });

  test("refuses a new map from an unnamed agent", async () => {
    const maps = await store();
    await expect(maps.control("map_create", request(), spaceId)).rejects.toThrow("agent_connect");
    expect(disk.maps.size).toBe(0);
  });

  test("creates a map for a connected agent", async () => {
    const maps = await store();
    await maps.control("map_create", request(), spaceId, agentId);
    expect(disk.maps.size).toBe(1);
  });
});

describe("removing an agent's changes", () => {
  async function agentBatch(maps: MapStore, mapId: string) {
    const snapshot = maps.snapshot(mapId);
    await maps.control(
      "map_update",
      {
        mapId,
        revision: snapshot.revision,
        operations: [
          { op: "rename", title: "Agent title" },
          { op: "add_node", documentId: gardenId, headingId: headingId(documents.get(gardenId)!, "Light") },
          { op: "connect", from: snapshot.nodes[0].id, to: snapshot.nodes[1].id, label: "feeds" },
        ],
      },
      spaceId,
      agentId,
    );
    return maps.snapshot(mapId).points.at(-1)!.id;
  }

  test("keeps the writer's later work", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    const pointId = await agentBatch(maps, mapId);
    const soil = node(maps, mapId, "Soil");
    await maps.act(mapId, {
      kind: "edit",
      operations: [{ kind: "move-node", nodeId: soil.id, x: 900, y: 900 }],
    });
    let kept = -1;
    await maps.act(mapId, { kind: "revert-point", pointId }, (count) => (kept = count));
    expect(kept).toBe(0);
    expect(maps.snapshot(mapId).title).toBe("Plan");
    expect(maps.snapshot(mapId).connections).toHaveLength(0);
    expect(titles(maps, mapId)).toEqual(["Soil", "Water"]);
    expect(node(maps, mapId, "Soil")).toMatchObject({ x: 900, y: 900 });
  });

  test("keeps and counts what the writer changed afterwards", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    const pointId = await agentBatch(maps, mapId);
    const light = node(maps, mapId, "Light");
    const connection = maps.snapshot(mapId).connections[0];
    await maps.act(mapId, {
      kind: "edit",
      operations: [
        { kind: "rename", title: "My title" },
        { kind: "move-node", nodeId: light.id, x: 700, y: 700 },
        { kind: "update-connection", connectionId: connection.id, label: "mine" },
      ],
    });
    let kept = -1;
    await maps.act(mapId, { kind: "revert-point", pointId }, (count) => (kept = count));
    expect(kept).toBe(3);
    expect(maps.snapshot(mapId).title).toBe("My title");
    expect(titles(maps, mapId)).toEqual(["Light", "Soil", "Water"]);
    expect(maps.snapshot(mapId).connections[0].label).toBe("mine");
  });
});

describe("saved Undo", () => {
  test("undoes and redoes after reopening", async () => {
    const first = await store();
    const mapId = await gardenMap(first);
    const soil = node(first, mapId, "Soil");
    const water = node(first, mapId, "Water");
    await first.act(mapId, {
      kind: "edit",
      operations: [
        {
          kind: "add-connection",
          connection: { id: crypto.randomUUID(), from: soil.id, to: water.id, label: "", arrow: "none", route: null },
        },
      ],
    });
    await first.act(mapId, { kind: "edit", operations: [{ kind: "remove-node", nodeId: soil.id }] });

    const second = await store();
    await second.act(mapId, { kind: "undo" });
    expect(titles(second, mapId)).toEqual(["Soil", "Water"]);
    expect(second.snapshot(mapId).connections).toHaveLength(1);

    const third = await store();
    await third.act(mapId, { kind: "redo" });
    expect(titles(third, mapId)).toEqual(["Water"]);
    await third.act(mapId, { kind: "undo" });
    await third.act(mapId, { kind: "undo" });
    await third.act(mapId, { kind: "undo" });
    expect(third.snapshot(mapId).nodes).toHaveLength(0);
    expect(third.snapshot(mapId).canUndo).toBe(false);
  });

  test("ignores a half-written history line", async () => {
    const first = await store();
    const mapId = await gardenMap(first);
    disk.histories.set(mapId, `${disk.histories.get(mapId)}\n{"kind":"st`);
    const second = await store();
    await second.act(mapId, { kind: "undo" });
    expect(second.snapshot(mapId).nodes).toHaveLength(0);
  });

  test("reopens the agent change as undone after Undo", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    await maps.control(
      "map_update",
      { mapId, revision: maps.snapshot(mapId).revision, operations: [{ op: "rename", title: "Other" }] },
      spaceId,
      agentId,
    );
    await maps.act(mapId, { kind: "undo" });
    expect(maps.snapshot(mapId).title).toBe("Plan");
    expect(maps.snapshot(mapId).points[0].status).toBe("undone");
    await maps.act(mapId, { kind: "redo" });
    expect(maps.snapshot(mapId).points[0].status).toBe("open");
  });
});

describe("heading recognition", () => {
  const section = (content: Record<string, any>, title: string) => {
    const index = content.content.findIndex(
      (child: any) => child.type === "heading" && child.content[0].text === title,
    );
    return { index, nodes: content.content.slice(index, index + 2) };
  };

  test("reconnects a section that returns under a new identity", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    const full = documents.get(gardenId)!;
    documents.set(gardenId, edited(full, (content) => content.content.splice(section(content, "Soil").index, 2)));
    await maps.refresh();
    expect(node(maps, mapId, "Soil").status).toBe("detached");

    documents.set(
      gardenId,
      edited(full, (content) => (section(content, "Soil").nodes[0].attrs.identity = "returned")),
    );
    expect(await maps.refresh()).toBe(true);
    expect(node(maps, mapId, "Soil")).toMatchObject({ status: "attached", headingId: "returned" });
  });

  test("asks instead of attaching when title and text both changed", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    documents.set(
      gardenId,
      edited(documents.get(gardenId)!, (content) => {
        const { nodes } = section(content, "Soil");
        nodes[0].attrs.identity = "rewritten";
        nodes[0].content[0].text = "Ground";
        nodes[1].content[0].text = "Entirely different sentences now.";
      }),
    );
    await maps.refresh();
    const soil = node(maps, mapId, "Soil");
    expect(soil.status).toBe("detached");
    expect(soil.matches[0]).toMatchObject({ headingId: "rewritten", title: "Ground", likely: true });
  });

  test("does not guess between two identical returns", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    documents.set(
      gardenId,
      edited(documents.get(gardenId)!, (content) => {
        const { index, nodes } = section(content, "Soil");
        const copies = [structuredClone(nodes), structuredClone(nodes)];
        copies[0][0].attrs.identity = "first";
        copies[1][0].attrs.identity = "second";
        content.content.splice(index, 2, ...copies.flat());
      }),
    );
    await maps.refresh();
    expect(node(maps, mapId, "Soil").status).toBe("detached");
  });

  test("follows a section moved into another document", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    const full = documents.get(gardenId)!;
    const moved = headingId(full, "Soil");
    let taken: unknown[] = [];
    documents.set(
      gardenId,
      edited(full, (content) => (taken = content.content.splice(section(content, "Soil").index, 2))),
    );
    documents.set(shedId, edited(read("# Shed"), (content) => content.content.push(...taken)));
    await maps.refresh();
    expect(node(maps, mapId, "Soil")).toMatchObject({ documentId: shedId, headingId: moved });
  });

  test("follows a moved section that left an empty heading behind", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    const full = documents.get(gardenId)!;
    const moved = headingId(full, "Soil");
    let taken: any[] = [];
    documents.set(
      gardenId,
      edited(full, (content) => {
        const { index, nodes } = section(content, "Soil");
        taken = structuredClone(nodes);
        content.content.splice(index, 2, { ...nodes[0], content: [] });
      }),
    );
    await maps.refresh();
    expect(maps.snapshot(mapId).nodes.find((item) => item.headingId === moved)?.documentId).toBe(gardenId);
    documents.set(shedId, edited(read("# Shed"), (content) => content.content.push(...taken)));
    await maps.refresh();
    expect(node(maps, mapId, "Soil")).toMatchObject({ documentId: shedId, headingId: moved });
  });

  test("offers a rewritten section next to identical copies elsewhere", async () => {
    const maps = await store();
    const mapId = await gardenMap(maps);
    const full = documents.get(gardenId)!;
    for (const name of ["first", "second", "third"])
      documents.set(
        name,
        edited(full, (content) => {
          const copy = section(content, "Soil").nodes;
          copy[0].attrs.identity = name;
        }),
      );
    documents.set(
      gardenId,
      edited(full, (content) => {
        const { index, nodes } = section(content, "Soil");
        const rewritten = structuredClone(nodes);
        rewritten[0].attrs.identity = "rewritten";
        rewritten[0].content[0].text = "Ground";
        rewritten[1].content[0].text = "Entirely new advice about paving stones.";
        content.content.splice(index, 2, ...rewritten);
      }),
    );
    await maps.refresh();
    expect(node(maps, mapId, "Soil").matches.map((match) => match.headingId)).toContain("rewritten");
  });
});
