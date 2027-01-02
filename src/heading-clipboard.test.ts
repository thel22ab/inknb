import { describe, expect, test } from "vitest";
import { Slice, Fragment } from "prosemirror-model";
import { releaseTakenHeadings, titledHeadingIdentities } from "./heading-clipboard";
import { nativeSchema } from "./native-schema";

const { doc, heading, paragraph } = nativeSchema.nodes;
const soil = heading.create({ level: 2, identity: "soil" }, nativeSchema.text("Soil"));
const pasted = new Slice(Fragment.from(soil), 0, 0);
const intro = paragraph.create({ identity: "intro" }, nativeSchema.text("Intro"));

const identity = (slice: Slice) => slice.content.firstChild!.attrs.identity;

describe("pasted headings", () => {
  test("keep their identity after a cut", () => {
    expect(identity(releaseTakenHeadings(pasted, doc.create(null, [intro]), null))).toBe("soil");
  });

  test("give up their identity when the original stays", () => {
    const document = doc.create(null, [intro, soil]);
    expect(identity(releaseTakenHeadings(pasted, document, { from: 1, to: 1 }))).toBeNull();
  });

  test("keep their identity when pasted over the original", () => {
    const document = doc.create(null, [intro, soil]);
    const replaced = { from: intro.nodeSize + 1, to: intro.nodeSize + soil.nodeSize - 1 };
    expect(identity(releaseTakenHeadings(pasted, document, replaced))).toBe("soil");
  });

  test("take their identity back from an emptied original", () => {
    const emptied = heading.create({ level: 2, identity: "soil" });
    const document = doc.create(null, [intro, emptied]);
    expect(identity(releaseTakenHeadings(pasted, document, null))).toBe("soil");
    expect(titledHeadingIdentities(doc.create(null, [emptied, soil]))).toEqual(new Set(["soil"]));
  });
});
