import { describe, expect, it } from "vitest";
import { coveredBySubscription, untilFor, ymd } from "./complimentary";

describe("untilFor", () => {
  const now = new Date(2026, 9, 18, 10, 0, 0);

  it("has no end date by default", () => {
    expect(untilFor("none", "", now)).toEqual({ until: null });
  });

  it("adds the preset's days", () => {
    expect(untilFor("30", "", now)).toEqual({ until: new Date(now.getTime() + 30 * 86_400_000).toISOString() });
  });

  it("ends a chosen day at its end, local time", () => {
    const r = untilFor("date", "2026-12-31", now);
    expect(r).toEqual({ until: new Date(2026, 11, 31, 23, 59, 59).toISOString() });
  });

  it("refuses a malformed, impossible or past day", () => {
    expect(untilFor("date", "next week", now)).toHaveProperty("error");
    expect(untilFor("date", "2026-02-30", now)).toHaveProperty("error");
    expect(untilFor("date", "2026-10-17", now)).toHaveProperty("error");
    expect(untilFor("date", ymd(now), now)).toEqual({ until: new Date(2026, 9, 18, 23, 59, 59).toISOString() });
  });
});

describe("coveredBySubscription", () => {
  const sub = (plan: "free" | "pro" | "premium", status = "active") => ({
    plan,
    status,
    interval: "month" as const,
    seats: 3,
    billed_seats: 3,
    current_period_end: null,
    cancel_at_period_end: false,
    stripe_customer_id: null,
    stripe_subscription_id: null,
  });
  const comp = (plan: "pro" | "premium", active = true) => ({ plan, until: null, note: "", active });

  it("is covered when the workspace pays for the same plan or a higher one", () => {
    expect(coveredBySubscription({ complimentary: comp("pro"), subscription: sub("pro") })).toBe(true);
    expect(coveredBySubscription({ complimentary: comp("pro"), subscription: sub("premium", "past_due") })).toBe(true);
  });

  it("applies over a lower, unpaid or missing subscription", () => {
    expect(coveredBySubscription({ complimentary: comp("premium"), subscription: sub("pro") })).toBe(false);
    expect(coveredBySubscription({ complimentary: comp("pro"), subscription: sub("pro", "canceled") })).toBe(false);
    expect(coveredBySubscription({ complimentary: comp("pro"), subscription: null })).toBe(false);
  });

  it("is never covered once it ended or without one", () => {
    expect(coveredBySubscription({ complimentary: comp("pro", false), subscription: sub("premium") })).toBe(false);
    expect(coveredBySubscription({ complimentary: null, subscription: sub("premium") })).toBe(false);
  });
});
