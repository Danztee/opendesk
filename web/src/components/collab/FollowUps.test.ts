import { describe, expect, it } from "vitest";
import { messageTime, weekdayClock } from "@/lib/format";
import { followUpWhen } from "./FollowUps";

describe("followUpWhen", () => {
  // Sunday, Dec 6 2026, 9:00 local.
  const now = new Date(2026, 11, 6, 9, 0).getTime();
  const at = (days: number) => new Date(2026, 11, 6 + days, 7, 17).toISOString();

  it("names the weekday within the coming six days", () => {
    expect(followUpWhen(at(1), now)).toBe(weekdayClock(at(1)));
    expect(followUpWhen(at(6), now)).toBe(weekdayClock(at(6)));
  });

  it("gives the date a week out, so it never reads as today", () => {
    expect(followUpWhen(at(7), now)).toBe(messageTime(at(7), now));
    expect(followUpWhen(at(7), now)).not.toBe(weekdayClock(at(7)));
  });

  it("gives today's time alone", () => {
    expect(followUpWhen(new Date(2026, 11, 6, 15, 0).toISOString(), now)).toBe(messageTime(new Date(2026, 11, 6, 15, 0).toISOString(), now));
  });
});
