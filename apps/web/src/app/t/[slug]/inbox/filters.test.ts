import { describe, expect, it } from "vitest";
import { inboxHref, parseInboxFilter } from "./filters";

describe("inbox filters", () => {
  it("defaults to open conversations and drops invalid values", () => {
    expect(parseInboxFilter({})).toEqual({ view: "open" });
    expect(
      parseInboxFilter({ view: "drop table", before: "yesterday", beforeId: "1 or 1=1", q: "x" }),
    ).toEqual({ view: "open" });
  });

  it("keeps a valid view, search and cursor", () => {
    const f = parseInboxFilter({
      view: "mine",
      q: "  rice  ",
      before: "2026-12-04T10:00:00.000Z",
      beforeId: "11111111-1111-4111-8111-111111111111",
    });
    expect(f).toEqual({
      view: "mine",
      q: "rice",
      before: "2026-12-04T10:00:00.000Z",
      beforeId: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("rejects over-long searches and uses the first of repeated params", () => {
    expect(parseInboxFilter({ q: "a".repeat(101) }).q).toBeUndefined();
    expect(parseInboxFilter({ view: ["resolved", "all"] }).view).toBe("resolved");
  });

  it("builds links that keep view and search, and only page when asked", () => {
    expect(inboxHref("acme", { view: "open" })).toBe("/t/acme/inbox");
    expect(inboxHref("acme", { view: "human", q: "kandy" })).toBe(
      "/t/acme/inbox?view=human&q=kandy",
    );
    expect(
      inboxHref("acme", { view: "open" }, { before: "2026-12-04T10:00:00.000Z", beforeId: "x" }),
    ).toBe("/t/acme/inbox?before=2026-12-04T10%3A00%3A00.000Z&beforeId=x");
  });
});
