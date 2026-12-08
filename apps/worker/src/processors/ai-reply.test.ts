import { describe, expect, it } from "vitest";
import { usePreparedStatements } from "../db";
import { newestFirst } from "./ai-reply";

const at = (iso: string) => new Date(`2026-01-01T10:00:${iso}Z`);
const row = (id: string, direction: "inbound" | "outbound", occurred: string, created: string) => ({
  id,
  direction,
  occurred_at: at(occurred),
  created_at: at(created),
});

describe("newestFirst", () => {
  it("puts a customer message after our reply sent earlier in the same second", () => {
    const rows = [
      row("reply", "outbound", "05.830", "05.830"),
      row("follow-up", "inbound", "05.000", "05.940"),
      row("question", "inbound", "03.000", "03.100"),
    ];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["follow-up", "reply", "question"]);
  });

  it("keeps a customer message that came before our reply before it", () => {
    const rows = [
      row("reply", "outbound", "05.830", "05.830"),
      row("question", "inbound", "05.000", "05.200"),
    ];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["reply", "question"]);
  });

  it("keeps old imported messages old, whenever they were stored", () => {
    const rows = [
      row("imported", "inbound", "01.000", "30.000"),
      row("reply", "outbound", "05.830", "05.830"),
    ];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["reply", "imported"]);
  });

  it("orders customer messages of the same second by arrival", () => {
    const rows = [row("a", "inbound", "05.000", "05.100"), row("b", "inbound", "05.000", "05.300")];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("usePreparedStatements", () => {
  const direct = "postgresql://u:p@db.example.supabase.co:5432/postgres";
  const transactionPooler = "postgresql://u:p@aws-0-x.pooler.supabase.com:6543/postgres";
  it("is on for direct and session connections, off for the transaction pooler", () => {
    expect(usePreparedStatements(direct, undefined)).toBe(true);
    expect(usePreparedStatements("postgres://u:p@localhost/postgres", "")).toBe(true);
    expect(usePreparedStatements(transactionPooler, undefined)).toBe(false);
  });
  it("can be forced either way", () => {
    expect(usePreparedStatements(direct, "false")).toBe(false);
    expect(usePreparedStatements(transactionPooler, "true")).toBe(true);
  });
  it("stays off for an address it cannot read", () => {
    expect(usePreparedStatements("not a url", undefined)).toBe(false);
  });
});
