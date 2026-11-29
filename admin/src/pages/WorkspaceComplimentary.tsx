// The workspace's complimentary plan card: Pro or Premium given without a subscription,
// until a date or until changed, with the actions that give, change and end it
// (contracts/admin.md "Complimentary plan").

import { ChevronDown, Gift, Pencil, XCircle } from "lucide-react";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ActionMenuItem } from "@/components/ActionButton";
import { PlanPill } from "@/components/pills";
import { KV, Notice, Section } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Dialog } from "@/components/ui/dialog";
import { Field, TextInput } from "@/components/ui/input";
import { Menu, MenuContent, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { Segmented } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api/client";
import { api } from "@/lib/api/endpoints";
import type { AdminComplimentary, AdminWorkspace, ComplimentaryPlan } from "@/lib/api/types";
import { COMPLIMENTARY_PLANS, coveredBySubscription, PER_SEAT, UNTIL_CHOICES, untilFor, ymd, type UntilChoice } from "@/lib/complimentary";
import { number, shortDate } from "@/lib/format";

function Ends({ c }: { c: AdminComplimentary }) {
  const { t } = useTranslation("workspaces");
  if (!c.active) return <Badge tone="gray">{t("complimentary.endedOn", { date: shortDate(c.until!) })}</Badge>;
  return <span className="text-fg-2">{c.until ? shortDate(c.until) : t("complimentary.noEnd")}</span>;
}

export function ComplimentarySection({ w, billing, onSaved }: { w: AdminWorkspace; billing: boolean; onSaved: (w: AdminWorkspace) => void }) {
  const { t } = useTranslation(["workspaces", "common"]);
  const c = w.complimentary;
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);

  const end = () => {
    if (!c) return;
    const plan = t(`common:plan.${c.plan}`);
    confirm.show(
      <Trans
        t={t}
        i18nKey={c.active ? "complimentary.end.body" : "complimentary.end.bodyEnded"}
        values={{ name: w.name, plan, date: c.until ? shortDate(c.until) : "" }}
        components={{ b: <span className="font-medium text-fg" /> }}
      />,
      async () => {
        onSaved(await api.workspaces.setComplimentary(w.id, { plan: "none" }));
        toast.success(c.active ? t("complimentary.end.done") : t("complimentary.end.doneEnded"));
      },
      c.active
        ? { title: t("complimentary.end.title"), confirmLabel: t("complimentary.end.button"), danger: true }
        : { title: t("complimentary.end.titleEnded"), confirmLabel: t("complimentary.end.buttonEnded") },
    );
  };

  return (
    <Section
      title={t("complimentary.title")}
      actions={
        <Menu>
          <MenuTrigger asChild>
            <Button variant="secondary" size="xs" iconRight={<ChevronDown />}>
              {t("common:actions.change")}
            </Button>
          </MenuTrigger>
          <MenuContent className="w-[250px]">
            <ActionMenuItem perm="workspaces.limits" icon={c ? <Pencil /> : <Gift />} onSelect={() => setOpen(true)}>
              {c ? t("complimentary.edit.title") : t("complimentary.give.title")}
            </ActionMenuItem>
            {c && (
              <>
                <MenuSeparator />
                <ActionMenuItem perm="workspaces.limits" icon={<XCircle />} danger={c.active} onSelect={end}>
                  {c.active ? t("complimentary.end.button") : t("complimentary.end.buttonEnded")}
                </ActionMenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
      }
    >
      <KV
        items={
          c
            ? [
                [t("complimentary.plan"), <PlanPill plan={c.plan} />],
                [t("complimentary.ends"), <Ends c={c} />],
                ...(c.note ? ([[t("complimentary.note"), <span className="whitespace-pre-wrap text-fg-2">{c.note}</span>]] as [React.ReactNode, React.ReactNode][]) : []),
              ]
            : [[t("complimentary.plan"), <span className="text-fg-3">{t("complimentary.none")}</span>]]
        }
      />
      <p className="mt-3 text-[11.5px] leading-4 text-fg-3">
        {!billing ? t("complimentary.hintNoBilling") : coveredBySubscription(w) ? t("complimentary.covered") : t("complimentary.hintBilling")}
      </p>

      {open && <ComplimentaryDialog w={w} billing={billing} onClose={() => setOpen(false)} onSaved={onSaved} />}
    </Section>
  );
}

function ComplimentaryDialog({ w, billing, onClose, onSaved }: { w: AdminWorkspace; billing: boolean; onClose: () => void; onSaved: (w: AdminWorkspace) => void }) {
  const { t } = useTranslation(["workspaces", "common"]);
  const c = w.complimentary;
  // An ended plan's date is in the past, so changing it starts from no end date.
  const keepDate = !!c?.active && !!c.until;
  const [plan, setPlan] = useState<ComplimentaryPlan>(c?.plan ?? "pro");
  const [choice, setChoice] = useState<UntilChoice>(keepDate ? "date" : "none");
  const [date, setDate] = useState(keepDate ? ymd(new Date(c!.until!)) : "");
  const [note, setNote] = useState(c?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const until = untilFor(choice, date);
  const dateError = "error" in until ? until.error : undefined;
  const n = note.trim();
  const ok = !dateError && n.length <= 200;
  const planName = t(`common:plan.${plan}`);

  const save = async () => {
    setTouched(true);
    if (!ok || busy || "error" in until) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.workspaces.setComplimentary(w.id, { plan, until: until.until, note: n }));
      toast.success(
        c ? t("complimentary.edit.done") : until.until ? t("complimentary.give.doneUntil", { plan: planName, date: shortDate(until.until) }) : t("complimentary.give.done", { plan: planName }),
      );
      onClose();
    } catch (e) {
      setBusy(false);
      setError(errorMessage(e));
    }
  };

  const seats = Math.max(w.subscription?.billed_seats ?? w.members_list.filter((m) => m.role !== "viewer").length, 1);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={c ? t("complimentary.edit.title") : t("complimentary.give.title")}
      description={t("complimentary.give.description", { name: w.name })}
      size="sm"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("common:actions.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!ok && touched} onClick={() => void save()}>
            {c ? t("common:actions.save") : t("complimentary.give.confirm", { plan: planName })}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {!billing && <Notice kind="info">{t("complimentary.noBilling")}</Notice>}
        <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium">{t("complimentary.plan")}</span>
          <Segmented value={plan} onChange={setPlan} options={COMPLIMENTARY_PLANS.map((p) => ({ value: p, label: t(`common:plan.${p}`) }))} />
          <span className="text-[12px] text-fg-3">
            {t("complimentary.planHint", { count: seats, n: number(seats), ai: PER_SEAT[plan].ai, gb: number(PER_SEAT[plan].storageGb) })}
          </span>
        </div>
        <Field label={t("complimentary.ends")}>
          {(p) => <Select id={p.id} aria-label={t("complimentary.ends")} value={choice} onChange={setChoice} options={UNTIL_CHOICES.map((u) => ({ value: u, label: t(`complimentary.until.${u}`) }))} />}
        </Field>
        {choice === "date" && (
          <Field label={t("complimentary.lastDay")} hint={t("complimentary.lastDayHint")} error={touched || date ? dateError : undefined}>
            {(p) => <TextInput {...p} autoFocus inputMode="numeric" placeholder="2026-12-31" autoComplete="off" spellCheck={false} value={date} onChange={(e) => setDate(e.target.value)} />}
          </Field>
        )}
        {choice !== "date" && choice !== "none" && "until" in until && until.until && (
          <p className="-mt-2 text-[11.5px] text-fg-3">{t("complimentary.endsOn", { date: shortDate(until.until) })}</p>
        )}
        <Field
          label={t("complimentary.note")}
          optional
          hint={t("complimentary.noteHint", { length: note.length, max: 200 })}
          error={note.length > 200 ? t("common:reason.tooLong", { max: 200 }) : undefined}
        >
          {(p) => <TextInput {...p} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("complimentary.notePlaceholder")} />}
        </Field>
        {error && <Notice>{error}</Notice>}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
