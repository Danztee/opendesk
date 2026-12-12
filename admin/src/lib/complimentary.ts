// Complimentary plans (contracts/admin.md "Complimentary plan"): the end date
// presets the panel offers, turning a choice into the RFC 3339 time the API
// takes, and the plans' numbers the dialog describes.

import { i18n } from "@/i18n";
import type { AdminWorkspace, ComplimentaryPlan } from "./api/types";

export type UntilChoice = "none" | "14" | "30" | "90" | "365" | "date";

/** The choices, in order; each label is `complimentary.until.<choice>` in the workspaces catalog. */
export const UNTIL_CHOICES: UntilChoice[] = ["none", "14", "30", "90", "365", "date"];

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A local calendar day as YYYY-MM-DD. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The end of a complimentary plan for a choice: null for no end date, an ISO
 * time for a preset (now plus the days) or a date (the end of that local day),
 * or an error when the date is not a real day in the future.
 */
export function untilFor(choice: UntilChoice, date: string, now = new Date()): { until: string | null } | { error: string } {
  if (choice === "none") return { until: null };
  if (choice !== "date") return { until: new Date(now.getTime() + Number(choice) * 86_400_000).toISOString() };
  const m = YMD.exec(date.trim());
  if (!m) return { error: i18n.t("workspaces:complimentary.dateError.format") };
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const end = new Date(y, mo - 1, d, 23, 59, 59);
  if (end.getFullYear() !== y || end.getMonth() !== mo - 1 || end.getDate() !== d) return { error: i18n.t("workspaces:complimentary.dateError.noSuchDay") };
  if (end.getTime() <= now.getTime()) return { error: i18n.t("workspaces:complimentary.dateError.past") };
  return { until: end.toISOString() };
}

/** The plans, in order; each label is `plan.<plan>` in the common catalog. */
export const COMPLIMENTARY_PLANS: ComplimentaryPlan[] = ["pro", "premium"];

/** internal/plan's numbers per paid seat: the monthly AI allowance in USD and the Collab storage in GB. */
export const PER_SEAT: Record<ComplimentaryPlan, { ai: number; storageGb: number }> = {
  pro: { ai: 10, storageGb: 10 },
  premium: { ai: 15, storageGb: 50 },
};

const RANK: Record<string, number> = { pro: 1, premium: 2 };

/**
 * Whether a complimentary plan in effect changes nothing now: the workspace pays for
 * the same plan or a higher one, and the higher of the two applies.
 */
export function coveredBySubscription(w: Pick<AdminWorkspace, "complimentary" | "subscription">): boolean {
  const c = w.complimentary;
  const s = w.subscription;
  if (!c?.active || !s || !["active", "trialing", "past_due"].includes(s.status)) return false;
  return (RANK[s.plan] ?? 0) >= RANK[c.plan];
}
