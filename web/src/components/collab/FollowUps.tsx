// Follow-ups (contracts/collab.md "Follow-ups"): the composer's "Follow up if no reply" choice,
// the dialog that writes the follow-up text without leaving the email, and the conversation's line
// saying when its follow-up goes, with what it will say and Cancel. The texts are the member's own
// (Settings → Mail follow-ups); a send copies them, and any later message in the conversation stops it.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { ChevronDown, Pencil, Repeat, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api/endpoints";
import type { MailFollowUpSettings, MailThreadFollowUp } from "@/lib/api/types";
import { escapeHtml, isBlankHtml } from "@/lib/collab/html";
import { cn } from "@/lib/cn";
import { fullDate, messageTime, weekdayClock } from "@/lib/format";
import { q, qk } from "@/lib/queries";
import { sanitizeHtml } from "@/lib/sanitize";
import { RichEditor } from "@/components/editor/RichEditor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuChoice, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";

/** The delays the composer offers, in hours. */
export const FOLLOW_UP_CHOICES = [24, 48, 72, 168] as const;

/** "1 day", "3 days", "1 week": a delay in hours, as the menu says it. */
export function followUpDelayLabel(hours: number, t: TFunction<"collab">): string {
  if (hours % 168 === 0) return t("followUps.weeks", { count: hours / 168 });
  if (hours % 24 === 0) return t("followUps.days", { count: hours / 24 });
  return t("followUps.hours", { count: hours });
}

/** When a follow-up goes: the weekday within the coming six days ("Wed 9:00 AM"), else the date
 * ("Dec 13 · 9:00 AM"), so a follow-up a week out never reads as today. */
export function followUpWhen(iso: string, now = Date.now()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date(iso)) - day(new Date(now))) / 86_400_000);
  return days >= 1 && days <= 6 ? weekdayClock(iso) : messageTime(iso, now);
}

/** The text offered to someone who never wrote one, in their language. */
export function suggestedFollowUp(t: TFunction<"collab">): string {
  return `<p>${escapeHtml(t("followUps.suggestion"))}</p>`;
}

/** The composer's follow-up choice: off (0) or hours after it goes out. Someone without a follow-up
 * text picks a delay as anyone does, and writes the text in a dialog before it is set. */
export function FollowUpMenu({ hours, onChange, disabled }: { hours: number; onChange: (hours: number) => void; disabled?: boolean }) {
  const { t } = useTranslation("collab");
  const { data: settings, isLoading } = useQuery(q.mailFollowUpSettings());
  const configured = !!settings?.configured;
  const on = hours > 0 && configured;
  // The delay waiting on the dialog: a number to set once the text is saved, 0 to only edit the text.
  const [writing, setWriting] = useState<number | null>(null);
  const [session, setSession] = useState(0);
  const write = (h: number) => {
    setSession((n) => n + 1);
    setWriting(h);
  };
  const label = on ? t("followUps.composerOn", { delay: followUpDelayLabel(hours, t) }) : t("followUps.composer");
  const pick = (h: number) => (h === 0 || configured ? onChange(h) : write(h));
  return (
    <>
      <Menu>
        <Tooltip content={label}>
          <MenuTrigger asChild>
            <button
              type="button"
              aria-label={label}
              disabled={disabled}
              className={cn(
                "flex h-7 items-center gap-1 rounded-md px-1.5 text-[11.5px] outline-none transition-colors focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-40 data-[state=open]:bg-hover",
                on ? "bg-tone-blue-soft text-tone-blue hover:brightness-95" : "text-fg-3 hover:bg-hover hover:text-fg",
              )}
            >
              <Repeat className="size-3.5" />
              {on && <span className="whitespace-nowrap font-medium">{followUpDelayLabel(hours, t)}</span>}
            </button>
          </MenuTrigger>
        </Tooltip>
        <MenuContent align="start" className="w-[268px]">
          <MenuLabel>{t("followUps.composer")}</MenuLabel>
          {!isLoading && (
            <>
              <MenuChoice checked={!on} onSelect={() => pick(0)}>
                {t("followUps.off")}
              </MenuChoice>
              {FOLLOW_UP_CHOICES.map((h) => (
                <MenuChoice key={h} checked={on && hours === h} onSelect={() => pick(h)}>
                  {t("followUps.after", { delay: followUpDelayLabel(h, t) })}
                </MenuChoice>
              ))}
              <p className="px-2 pb-1.5 pt-1 text-[11.5px] leading-snug text-fg-3">
                {!configured
                  ? t("followUps.firstTime")
                  : settings?.second_html
                    ? t("followUps.howTwo", { delay: followUpDelayLabel(settings.second_after_hours, t) })
                    : t("followUps.how")}
              </p>
              {configured && (
                <>
                  <MenuSeparator />
                  <MenuItem icon={<Pencil />} onSelect={() => write(0)}>
                    {t("followUps.editText")}
                  </MenuItem>
                </>
              )}
            </>
          )}
        </MenuContent>
      </Menu>
      {settings && (
        // A new key each time it opens, so it starts from what is saved; closing keeps it for its animation.
        <FollowUpTextDialog
          key={session}
          open={writing !== null}
          onOpenChange={(o) => !o && setWriting(null)}
          settings={settings}
          hours={writing ?? 0}
          onSaved={() => {
            if (writing) onChange(writing);
            setWriting(null);
          }}
        />
      )}
    </>
  );
}

/** The follow-up text, written where the email is: the first text and Skip weekends. The second
 * follow-up stays as saved; Settings → Mail follow-ups has it. */
function FollowUpTextDialog({
  open,
  onOpenChange,
  settings,
  hours,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  settings: MailFollowUpSettings;
  hours: number;
  onSaved: () => void;
}) {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const [html, setHtml] = useState(() => (settings.configured ? settings.first_html : suggestedFollowUp(t)));
  const [skipWeekends, setSkipWeekends] = useState(settings.skip_weekends);
  const blank = isBlankHtml(html);
  const save = useMutation({
    mutationFn: () =>
      api.collab.followUps.saveSettings({ first_html: html, second_html: settings.second_html, second_after_hours: settings.second_after_hours, skip_weekends: skipWeekends }),
    onSuccess: (res) => {
      qc.setQueryData(qk.mailFollowUpSettings, res);
      toast.success(hours ? t("followUps.setOn", { delay: followUpDelayLabel(hours, t) }) : t("followUps.saved"));
      onSaved();
    },
    onError: (e) => toast.error(e, t("followUps.saveFailed")),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={settings.configured ? t("followUps.dialogEdit") : t("followUps.dialogTitle")}
      description={t("followUps.dialogHint")}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("followUps.dialogCancel")}
          </Button>
          <Button type="submit" form={FORM_ID} variant="primary" disabled={blank} loading={save.isPending}>
            {hours ? t("followUps.saveAndSet", { delay: followUpDelayLabel(hours, t) }) : t("followUps.save")}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!blank && !save.isPending) save.mutate();
        }}
      >
        <RichEditor
          value={html}
          onChange={setHtml}
          placeholder={t("followUps.firstPlaceholder")}
          ariaLabel={t("followUps.first")}
          toolbar="compact"
          autofocus
          className="rounded-md border border-line"
          contentClassName="min-h-[96px] text-[13px]"
        />
        <p className="text-[11.5px] leading-snug text-fg-3">{t("followUps.dialogQuote")}</p>
        <label className="flex items-start justify-between gap-4 rounded-md border border-line px-3 py-2.5">
          <span>
            <span className="block text-[12.5px] font-medium">{t("followUps.skipWeekends")}</span>
            <span className="mt-0.5 block text-[11.5px] text-fg-3">{t("followUps.skipWeekendsHint")}</span>
          </span>
          <Switch checked={skipWeekends} onCheckedChange={setSkipWeekends} aria-label={t("followUps.skipWeekends")} />
        </label>
      </form>
    </Dialog>
  );
}

const FORM_ID = "follow-up-text";

/** The conversation's next follow-up: when it goes and who set it, what it will say, and Cancel for who may act. */
export function FollowUpNotice({ threadId, followUp, canAct }: { threadId: string; followUp: MailThreadFollowUp; canAct: boolean }) {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const [showText, setShowText] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api.collab.followUps.cancel(followUp.id),
    onSuccess: () => toast.success(t("followUps.cancelled")),
    onError: (e) => toast.error(e, t("followUps.cancelFailed")),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.mailThread(threadId) });
      void qc.invalidateQueries({ queryKey: qk.mailFollowUps });
    },
  });
  const when = followUpWhen(followUp.due_at);
  const line = followUp.mine || !followUp.by
    ? t(followUp.step > 1 ? "followUps.noticeSecond" : "followUps.notice", { when })
    : t(followUp.step > 1 ? "followUps.noticeSecondBy" : "followUps.noticeBy", { when, name: followUp.by.name });
  const text = followUp.body_html && !isBlankHtml(followUp.body_html) ? followUp.body_html : "";
  return (
    <div className="px-1" data-testid="follow-up-notice">
      <div className="flex min-h-7 min-w-0 items-center gap-1.5 text-[11.5px] text-tone-blue">
        <Repeat className="size-3 shrink-0" aria-hidden />
        <Tooltip content={fullDate(followUp.due_at)}>
          <span className="min-w-0 truncate">{line}</span>
        </Tooltip>
        {text && (
          <button
            type="button"
            aria-expanded={showText}
            onClick={() => setShowText((v) => !v)}
            className="ml-1 inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)]"
          >
            {showText ? t("followUps.hideText") : t("followUps.showText")}
            <ChevronDown className={cn("size-3 transition-transform motion-reduce:transition-none", showText && "rotate-180")} />
          </button>
        )}
        {canAct && (
          <button
            type="button"
            onClick={() => cancel.mutate()}
            disabled={cancel.isPending}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-50"
          >
            <X className="size-3" />
            {t("followUps.cancel")}
          </button>
        )}
      </div>
      {showText && text && (
        <div
          className="prose-od mb-2 ml-[18px] mt-0.5 max-w-[640px] rounded-md border-l-2 border-tone-blue-line bg-sunken px-3 py-2 text-[12.5px] text-fg-2"
          data-ph-mask
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(text) }}
        />
      )}
    </div>
  );
}
