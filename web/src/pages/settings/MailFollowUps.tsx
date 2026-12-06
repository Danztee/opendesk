// Mail follow-ups (contracts/collab.md "Follow-ups"): the member's own follow-up texts, sent as
// a reply when nobody has written in the conversation by the time chosen at Send, and their
// follow-ups: what is scheduled, with Cancel, and how recent ones ended.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Row, Section, SettingsPage } from "@/components/layout";
import { followUpDelayLabel, followUpWhen, suggestedFollowUp } from "@/components/collab/FollowUps";
import { RichEditor } from "@/components/editor/RichEditor";
import { SaveBar } from "@/components/settings/SaveBar";
import { UnsavedGuard } from "@/components/settings2/UnsavedGuard";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api/endpoints";
import type { MailFollowUp, MailFollowUpSettings, MailFollowUpSettingsBody, MailFollowUpStatus } from "@/lib/api/types";
import { isBlankHtml } from "@/lib/collab/html";
import { cn } from "@/lib/cn";
import { fullDate, messageTime } from "@/lib/format";
import { q, qk } from "@/lib/queries";
import { tone, type Tone } from "@/lib/tones";

/** When the second follow-up can go after the first, in hours. */
const SECOND_AFTER = [24, 48, 72, 120, 168] as const;

const STATUS_TONE: Record<MailFollowUpStatus, Tone> = {
  scheduled: "blue",
  sending: "blue",
  sent: "green",
  replied: "green",
  stopped: "gray",
  cancelled: "gray",
  failed: "red",
};

export default function MailFollowUps() {
  const { t } = useTranslation("collab");
  const { data, isLoading } = useQuery(q.mailFollowUpSettings());
  return (
    <SettingsPage title={t("followUps.title")} description={t("followUps.description")}>
      {isLoading || !data ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-40 rounded-lg" />
          <Skeleton className="h-28 rounded-lg" />
        </div>
      ) : (
        // The texts' save bar stays at the bottom of the page, under the list.
        <Texts settings={data} />
      )}
    </SettingsPage>
  );
}

function Texts({ settings }: { settings: MailFollowUpSettings }) {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const initial: MailFollowUpSettingsBody = {
    first_html: settings.first_html,
    second_html: settings.second_html,
    second_after_hours: settings.second_after_hours,
    skip_weekends: settings.skip_weekends,
  };
  const [form, setForm] = useState(initial);
  const [base, setBase] = useState(initial);
  const set = (patch: Partial<MailFollowUpSettingsBody>) => setForm((f) => ({ ...f, ...patch }));
  const fillSuggestion = () => set({ first_html: suggestedFollowUp(t) });
  const blank = (v: string) => !v || isBlankHtml(v);
  const firstBlank = blank(form.first_html);
  const secondBlank = blank(form.second_html);
  const dirty = JSON.stringify(form) !== JSON.stringify(base);
  const save = useMutation({
    mutationFn: () => api.collab.followUps.saveSettings({ ...form, first_html: firstBlank ? "" : form.first_html, second_html: secondBlank ? "" : form.second_html }),
    onSuccess: (res) => {
      qc.setQueryData(qk.mailFollowUpSettings, res);
      const next = { first_html: res.first_html, second_html: res.second_html, second_after_hours: res.second_after_hours, skip_weekends: res.skip_weekends };
      setBase(form);
      // What the server keeps (sanitized) is what the next change compares against.
      if (blank(res.first_html) !== firstBlank) setForm(next);
      toast.success(t("followUps.saved"));
    },
    onError: (e) => toast.error(e, t("followUps.saveFailed")),
  });
  const delayOptions = SECOND_AFTER.map((h) => ({ value: String(h), label: t("followUps.after", { delay: followUpDelayLabel(h, t) }) }));
  if (!SECOND_AFTER.includes(form.second_after_hours as (typeof SECOND_AFTER)[number]))
    delayOptions.push({ value: String(form.second_after_hours), label: t("followUps.after", { delay: followUpDelayLabel(form.second_after_hours, t) }) });
  return (
    <>
      <Section title={t("followUps.texts")} description={t("followUps.textsHint")}>
        <UnsavedGuard when={dirty && !save.isPending} />
        <Row label={t("followUps.first")} description={t("followUps.firstHint")} stack>
          <RichEditor
            value={form.first_html}
            onChange={(first_html) => set({ first_html })}
            placeholder={t("followUps.firstPlaceholder")}
            ariaLabel={t("followUps.first")}
            toolbar="compact"
            className="rounded-md border border-line"
            contentClassName="min-h-[88px] text-[13px]"
          />
          {firstBlank && (
            <Button size="sm" variant="ghost" className="self-start" onClick={fillSuggestion}>
              {t("followUps.useSuggestion")}
            </Button>
          )}
        </Row>
        <Row label={t("followUps.second")} description={t("followUps.secondHint")} stack>
          <RichEditor
            value={form.second_html}
            onChange={(second_html) => set({ second_html })}
            placeholder={t("followUps.secondPlaceholder")}
            ariaLabel={t("followUps.second")}
            toolbar="compact"
            className="rounded-md border border-line"
            contentClassName="min-h-[72px] text-[13px]"
          />
          {firstBlank && !secondBlank && <p className="text-[11.5px] text-tone-red">{t("followUps.firstFirst")}</p>}
        </Row>
        <Row label={t("followUps.secondAfter")} description={t("followUps.secondAfterHint")}>
          <Select
            size="sm"
            value={String(form.second_after_hours)}
            onChange={(v) => set({ second_after_hours: Number(v) })}
            options={delayOptions}
            disabled={secondBlank}
            aria-label={t("followUps.secondAfter")}
            className="w-[180px]"
          />
        </Row>
        <Row label={t("followUps.skipWeekends")} description={t("followUps.skipWeekendsHint")}>
          <Switch checked={form.skip_weekends} onCheckedChange={(skip_weekends) => set({ skip_weekends })} aria-label={t("followUps.skipWeekends")} />
        </Row>
      </Section>
      <List />
      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        disabled={firstBlank && !secondBlank}
        onSave={() => save.mutate()}
        onDiscard={() => setForm(base)}
      />
    </>
  );
}

function List() {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const { data = [], isLoading } = useQuery(q.mailFollowUps());
  const cancel = useMutation({
    mutationFn: (f: MailFollowUp) => api.collab.followUps.cancel(f.id),
    onSuccess: () => toast.success(t("followUps.cancelled")),
    onError: (e) => toast.error(e, t("followUps.cancelFailed")),
    onSettled: (_r, _e, f) => {
      void qc.invalidateQueries({ queryKey: qk.mailFollowUps });
      void qc.invalidateQueries({ queryKey: qk.mailThread(f.thread_id) });
    },
  });
  return (
    <Section title={t("followUps.yours")} description={t("followUps.yoursHint")} flush>
      {isLoading ? (
        <Skeleton className="m-3 h-16 rounded-md" />
      ) : data.length === 0 ? (
        <EmptyState compact title={t("followUps.none")} description={t("followUps.noneHint")} />
      ) : (
        <ul className="divide-y divide-line-soft">
          {data.map((f) => {
            const active = f.status === "scheduled" || f.status === "sending";
            const to = f.to.map((a) => a.name || a.email).join(", ");
            return (
              <li key={f.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <Link
                    to="/mail/$box/{-$threadId}"
                    params={{ box: "sent", threadId: f.thread_id }}
                    search={{}}
                    className="block truncate text-[12.5px] font-medium text-fg outline-none hover:underline focus-visible:underline"
                    data-ph-mask
                  >
                    {f.subject || t("followUps.noSubject")}
                  </Link>
                  <div className="truncate text-[11.5px] text-fg-3" data-ph-mask>
                    {[to, t(f.step > 1 ? "followUps.stepSecond" : "followUps.stepFirst")].filter(Boolean).join(" · ")}
                    {f.status === "failed" && f.reason ? ` · ${f.reason}` : ""}
                  </div>
                </div>
                <span title={fullDate(active ? f.due_at : f.ended_at)} className="mono shrink-0 text-[11px] text-fg-4">
                  {active ? followUpWhen(f.due_at) : messageTime(f.ended_at ?? f.due_at)}
                </span>
                <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-medium", tone[STATUS_TONE[f.status]].soft, tone[STATUS_TONE[f.status]].text)}>
                  {t(`followUps.status.${f.status}`)}
                </span>
                {f.status === "scheduled" && (
                  <Button size="sm" variant="ghost" onClick={() => cancel.mutate(f)} disabled={cancel.isPending && cancel.variables?.id === f.id}>
                    {t("followUps.cancel")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
