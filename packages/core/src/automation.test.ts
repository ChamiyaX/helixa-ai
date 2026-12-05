import { describe, expect, it } from "vitest";
import {
  closedSince,
  closuresSchema,
  DEFAULT_HOURS,
  isOpen,
  isValidTimeZone,
  localParts,
  nextOpening,
  weeklyHoursSchema,
  zonedInstant,
  type HoursConfig,
} from "./hours";
import {
  firstMatchingRule,
  keywordRuleSchema,
  leadFieldsSchema,
  leadQuestionText,
  matchesKeywords,
  normalizeText,
  optCommand,
  renderText,
  validateLeadAnswer,
  yesNo,
  type LeadField,
} from "./automation";

// Colombo is UTC+05:30 with no DST.
const colombo: HoursConfig = { hours: DEFAULT_HOURS, closures: [], timezone: "Asia/Colombo" };
const at = (iso: string) => new Date(iso);

describe("business hours", () => {
  it("evaluates in the workspace time zone", () => {
    // 2026-12-07 is a Monday. 03:29Z = 08:59 local (closed), 03:30Z = 09:00 (open).
    expect(isOpen(colombo, at("2026-12-07T03:29:00Z"))).toBe(false);
    expect(isOpen(colombo, at("2026-12-07T03:30:00Z"))).toBe(true);
    // 12:29Z = 17:59 open; 12:30Z = 18:00 closed (close is exclusive).
    expect(isOpen(colombo, at("2026-12-07T12:29:00Z"))).toBe(true);
    expect(isOpen(colombo, at("2026-12-07T12:30:00Z"))).toBe(false);
    // Sunday is closed all day.
    expect(isOpen(colombo, at("2026-12-06T06:00:00Z"))).toBe(false);
  });

  it("finds the next opening across the weekend and closures", () => {
    // Saturday 14:00 local → Monday 09:00 local.
    expect(nextOpening(colombo, at("2026-12-05T08:30:00Z"))?.toISOString()).toBe(
      "2026-12-07T03:30:00.000Z",
    );
    // Monday is a closure (e.g. Poya day) → Tuesday 09:00.
    const poya = { ...colombo, closures: ["2026-12-07"] };
    expect(isOpen(poya, at("2026-12-07T06:00:00Z"))).toBe(false);
    expect(nextOpening(poya, at("2026-12-05T08:30:00Z"))?.toISOString()).toBe(
      "2026-12-08T03:30:00.000Z",
    );
    const never = {
      ...colombo,
      hours: { ...DEFAULT_HOURS, mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] },
    };
    expect(nextOpening(never, at("2026-12-05T08:30:00Z"))).toBeNull();
  });

  it("reports when the current closed period began (stable across messages)", () => {
    const a = closedSince(colombo, at("2026-12-07T14:00:00Z")); // Mon 19:30
    const b = closedSince(colombo, at("2026-12-07T20:00:00Z")); // Tue 01:30
    expect(a?.toISOString()).toBe("2026-12-07T12:30:00.000Z");
    expect(b?.toISOString()).toBe(a?.toISOString());
    // Sunday: the period began Saturday 13:00.
    expect(closedSince(colombo, at("2026-12-06T06:00:00Z"))?.toISOString()).toBe(
      "2026-12-05T07:30:00.000Z",
    );
  });

  it("handles daylight saving time zones", () => {
    // London switches to BST on 2027-03-28.
    expect(zonedInstant("Europe/London", "2027-03-27", 9 * 60).toISOString()).toBe(
      "2027-03-27T09:00:00.000Z",
    );
    expect(zonedInstant("Europe/London", "2027-03-29", 9 * 60).toISOString()).toBe(
      "2027-03-29T08:00:00.000Z",
    );
    expect(localParts("Europe/London", at("2027-03-29T08:00:00Z"))).toEqual({
      date: "2027-03-29",
      weekday: "mon",
      minutes: 540,
    });
  });

  it("validates schedules and closures", () => {
    expect(weeklyHoursSchema.safeParse(DEFAULT_HOURS).success).toBe(true);
    const bad = (mon: unknown) => weeklyHoursSchema.safeParse({ ...DEFAULT_HOURS, mon }).success;
    expect(bad([["18:00", "09:00"]])).toBe(false);
    expect(bad([["9:00", "18:00"]])).toBe(false);
    expect(
      bad([
        ["09:00", "13:00"],
        ["12:00", "18:00"],
      ]),
    ).toBe(false);
    expect(bad([["00:00", "24:00"]])).toBe(true);
    expect(closuresSchema.parse(["2026-12-24", "2026-12-04", "2026-12-24"])).toEqual([
      "2026-12-04",
      "2026-12-24",
    ]);
    expect(closuresSchema.safeParse(["24/12/2026"]).success).toBe(false);
    expect(isValidTimeZone("Asia/Colombo")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });
});

describe("opt-out and opt-in", () => {
  it("recognises whole-message commands in English, Singlish and Sinhala", () => {
    for (const t of [
      "STOP",
      " stop. ",
      "Stop all",
      "UNSUBSCRIBE",
      "opt-out",
      "නවත්වන්න",
      "nawaththanna",
    ])
      expect(optCommand(t)).toBe("opt_out");
    for (const t of ["START", "unstop", "Opt in"]) expect(optCommand(t)).toBe("opt_in");
  });

  it("does not treat ordinary sentences as commands", () => {
    for (const t of ["please don't stop my order", "where is the bus stop", "cancel", "", null])
      expect(optCommand(t)).toBeNull();
  });
});

describe("keyword rules", () => {
  it("matches whole words and phrases, case and punctuation insensitive", () => {
    expect(matchesKeywords("What's the PRICE?", ["price"])).toBe(true);
    expect(matchesKeywords("priceless", ["price"])).toBe(false);
    expect(matchesKeywords("I want a refund now!", ["money back", "refund"])).toBe(true);
    expect(matchesKeywords("මිල කීයද?", ["මිල"])).toBe(true);
    expect(normalizeText("  Hello,   WORLD!! ")).toBe("hello world");
  });

  it("picks the first enabled matching rule", () => {
    const rules = [
      { id: 1, keywords: ["refund"], enabled: false },
      { id: 2, keywords: ["refund", "complaint"], enabled: true },
      { id: 3, keywords: ["refund"], enabled: true },
    ];
    expect(firstMatchingRule("refund please", rules)?.id).toBe(2);
    expect(firstMatchingRule("hello", rules)).toBeNull();
  });

  it("validates rules and reserves opt-out keywords", () => {
    const base = {
      name: "Refunds",
      keywords: ["refund"],
      action: "handover",
      reply: "",
      enabled: true,
    };
    expect(keywordRuleSchema.safeParse(base).success).toBe(true);
    expect(keywordRuleSchema.safeParse({ ...base, action: "reply" }).success).toBe(false);
    expect(keywordRuleSchema.safeParse({ ...base, keywords: ["STOP"] }).success).toBe(false);
    expect(keywordRuleSchema.safeParse({ ...base, keywords: ["!!"] }).success).toBe(false);
  });
});

describe("lead capture", () => {
  const field = (over: Partial<LeadField>): LeadField => ({
    key: "f",
    label: "F",
    question: "Q?",
    type: "text",
    options: [],
    required: true,
    ...over,
  });

  it("validates answers by type", () => {
    expect(validateLeadAnswer(field({ type: "phone" }), "077 123 4567")).toEqual({
      ok: true,
      value: "0771234567",
    });
    expect(validateLeadAnswer(field({ type: "phone" }), "+94 77 123 4567")).toEqual({
      ok: true,
      value: "+94771234567",
    });
    expect(validateLeadAnswer(field({ type: "phone" }), "call me").ok).toBe(false);
    expect(validateLeadAnswer(field({ type: "email" }), "A@B.LK")).toEqual({
      ok: true,
      value: "a@b.lk",
    });
    expect(validateLeadAnswer(field({ type: "email" }), "nope").ok).toBe(false);
    expect(validateLeadAnswer(field({ type: "number" }), "4,500")).toEqual({
      ok: true,
      value: "4500",
    });
    const choice = field({ type: "choice", options: ["Colombo", "Kandy"] });
    expect(validateLeadAnswer(choice, "2")).toEqual({ ok: true, value: "Kandy" });
    expect(validateLeadAnswer(choice, "colombo")).toEqual({ ok: true, value: "Colombo" });
    expect(validateLeadAnswer(choice, "3").ok).toBe(false);
    expect(validateLeadAnswer(field({}), "  ").ok).toBe(false);
  });

  it("lets customers skip optional questions only", () => {
    expect(validateLeadAnswer(field({ required: false }), "skip")).toEqual({
      ok: true,
      value: null,
    });
    expect(validateLeadAnswer(field({ required: true }), "skip")).toEqual({
      ok: true,
      value: "skip",
    });
    expect(leadQuestionText(field({ required: false, type: "choice", options: ["A", "B"] }))).toBe(
      "Q?\n1. A\n2. B\n(Reply SKIP to skip.)",
    );
  });

  it("validates field lists", () => {
    const f = field({ key: "city" });
    expect(leadFieldsSchema.safeParse([f]).success).toBe(true);
    expect(leadFieldsSchema.safeParse([f, f]).success).toBe(false);
    expect(leadFieldsSchema.safeParse([field({ key: "City" })]).success).toBe(false);
    expect(leadFieldsSchema.safeParse([field({ type: "choice", options: ["A"] })]).success).toBe(
      false,
    );
  });

  it("reads yes / no in each language", () => {
    expect(yesNo("Yes!")).toBe("yes");
    expect(yesNo("ow")).toBe("yes");
    expect(yesNo("ඔව්")).toBe("yes");
    expect(yesNo("No")).toBe("no");
    expect(yesNo("එපා")).toBe("no");
    expect(yesNo("maybe later")).toBeNull();
  });
});

describe("renderText", () => {
  it("fills known placeholders and drops unknown or empty ones", () => {
    expect(
      renderText("Hi {{customer_name}}, {{business_name}} opens {{ next_opening }}.{{secret}}", {
        customer_name: "Nimal",
        business_name: "Acme",
        next_opening: "Monday 9:00 am",
      }),
    ).toBe("Hi Nimal, Acme opens Monday 9:00 am.");
    expect(renderText("Hi {{customer_name}}, welcome!", { customer_name: null })).toBe(
      "Hi, welcome!",
    );
    expect(renderText("{{customer_name}}", { customer_name: "a\nb" })).toBe("a b");
  });
});
