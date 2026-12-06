import type { CollabSendQuery } from "@/lib/api/endpoints";

/** The query of a send (Send and snooze, a follow-up): undefined when it asks for nothing more.
 * A follow-up carries the browser's time zone, which it skips weekends in. */
export function sendQuery(snoozeUntil?: string, followUpHours?: number): CollabSendQuery | undefined {
  if (!snoozeUntil && !followUpHours) return undefined;
  return {
    ...(snoozeUntil && { snooze_until: snoozeUntil }),
    ...(followUpHours && { follow_up_hours: followUpHours, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  };
}
