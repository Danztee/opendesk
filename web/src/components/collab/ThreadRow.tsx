// One conversation in a mail list: unread weight, participants, subject, snippet,
// time, star, attachment, the account's dot when the list spans accounts, labels,
// assignees, shared and comment marks. Hover offers archive, trash, read and star (and Snooze, and
// Done or Needs action, with Handling on); a right click opens its menu and the row drags to the sidebar.
// A click before the sender's name selects the row; anywhere else opens it.
// A waiting AI draft shows under it with Send, Edit and Discard where the list offers them.

import { motion, useReducedMotion } from "motion/react";
import { AlarmClock, Archive, CircleCheck, CircleDot, Mail, MailOpen, MessageSquare, Paperclip, PencilLine, Send, Sparkles, Star, Trash2, Users } from "lucide-react";
import { forwardRef, memo, type CSSProperties, type DragEvent, type HTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MailCategory, MailFolder, MailThread, MailThreadAction } from "@/lib/api/types";
import { cn } from "@/lib/cn";
import { fullDate, relShort } from "@/lib/format";
import { categoryTone } from "@/lib/collab/categories";
import { participantsLine } from "@/lib/collab/recipients";
import { tone } from "@/lib/tones";
import { normEmail } from "@/lib/collab/recipients";
import { Avatar, AvatarStack } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import { rowMotion } from "@/components/tickets/motion";
import { SnoozeMenu } from "@/components/tickets/detail/SnoozeMenu";
import { AccountDot, LabelPill } from "./bits";
import { ThreadMenu } from "./ThreadMenu";
import { useHeldSends } from "./outbox";

export type ThreadRowProps = {
  thread: MailThread;
  active: boolean;
  focused: boolean;
  selected: boolean;
  selecting: boolean;
  compact: boolean;
  /** The list spans accounts: show which one each conversation is in. */
  accountColor?: string;
  accountName?: string;
  /** Teammates' pictures by address (useMemberPictures); the sender's shows in place of their initials. */
  pictures?: ReadonlyMap<string, string>;
  /** Labels to show as pills (Gmail labels on the conversation, not the folder being viewed). */
  labels: MailFolder[];
  /** The inbox category it is sorted into, when the list is not that category's tab. */
  category?: MailCategory;
  ownEmails: Set<string>;
  onOpen: (t: MailThread) => void;
  onToggle: (t: MailThread, shift: boolean) => void;
  onHover?: (t: MailThread) => void;
  /** Hover actions; left out for viewers. */
  onAction?: (t: MailThread, a: MailThreadAction) => void;
  /** Its account has Handling on: hover offers Done or Needs action. */
  handling?: boolean;
  /** Snoozing from the hover buttons (with Handling on), as Gmail offers it there. */
  onSnooze?: (t: MailThread, at: Date) => void;
  /** Dragging the row (or the selection it is in) toward the sidebar; left out, it does not drag. */
  onDragOut?: (t: MailThread, e: DragEvent) => void;
  /** Acting on its waiting AI draft in place (Ready for review); left out where it is not offered. */
  onDraft?: (t: MailThread, a: AIDraftAction) => void;
  /** The AI draft is being sent or discarded. */
  draftBusy?: boolean;
};

/** What a context-menu trigger (components/ui/context-menu.tsx) puts on the row. */
type TriggerProps = Pick<HTMLAttributes<HTMLDivElement>, "onContextMenu" | "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"> & {
  "data-state"?: string;
  style?: CSSProperties;
};

export type AIDraftAction = "send" | "edit" | "discard";

/** A waiting AI draft under its conversation: who wrote it, to whom, its first lines, and Send, Edit, Discard (GH#430). */
function AIDraftStrip({ t, busy, onDraft }: { t: MailThread; busy?: boolean; onDraft: (t: MailThread, a: AIDraftAction) => void }) {
  const { t: tr } = useTranslation("collab");
  const d = t.ai_draft!;
  const to = d.to.map((a) => a.name || a.email).join(", ");
  const button = (a: AIDraftAction, label: string, hint: string, icon: ReactNode, primary?: boolean) => (
    <Tooltip content={hint}>
      <button
        type="button"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          onDraft(t, a);
        }}
        className={cn(
          "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium outline-none transition-colors focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-50 [&_svg]:size-3.5",
          primary ? "bg-inverse text-inverse-fg hover:bg-inverse-hover" : "text-fg-2 hover:bg-hover hover:text-fg",
        )}
      >
        {icon}
        {label}
      </button>
    </Tooltip>
  );
  return (
    // A click anywhere else on the strip opens the conversation, as on the row above (GH#591).
    // Its buttons act on the draft only, a disabled one (while busy) included.
    <div
      className="flex cursor-pointer items-center gap-2 border-b border-line-soft bg-sunken/40 py-1.5 pl-10 pr-3 transition-colors duration-100 hover:bg-sunken/70"
      onClick={(e) => {
        if ((e.target as Element).closest("button")) e.stopPropagation();
      }}
    >
      <span className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-sm bg-tone-violet-soft px-1.5 text-[10.5px] font-medium text-tone-violet">
        <Sparkles className="size-3" />
        {tr("thread.aiDraftBy", { name: d.drafted_by })}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-fg-3" data-ph-mask>
        {to && <span className="text-fg-2">{tr("thread.draftTo", { who: to })} · </span>}
        {d.snippet}
      </span>
      {button("send", tr("composer.send"), tr("list.aiDraftSendHint"), <Send />, true)}
      {button("edit", tr("list.aiDraftEdit"), tr("list.aiDraftEditHint"), <PencilLine />)}
      {button("discard", tr("composer.discard"), tr("composer.discardDraftTitle"), <Trash2 />)}
    </div>
  );
}

/** A snippet without what mail clients leave in it: link addresses and rules drawn with punctuation. */
function tidySnippet(text: string): string {
  return text
    .replace(/\(\s*https?:\/\/[^)\s]*\s*\)?/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_=~\-+]{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const quickClass =
  "flex size-6 items-center justify-center rounded-sm text-fg-3 outline-none transition-colors duration-100 hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:text-fg active:scale-95 [&_svg]:size-3.5";

function Quick({ label, shortcut, onClick, children }: { label: string; shortcut?: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        className={quickClass}
      >
        {children}
      </button>
    </Tooltip>
  );
}

const Row = forwardRef<HTMLDivElement, ThreadRowProps & TriggerProps>(function ThreadRow(
  { thread: t, active, focused, selected, selecting, compact, accountColor, accountName, pictures, labels, category, ownEmails, onOpen, onToggle, onHover, onAction, handling, onSnooze, onDragOut, onDraft, draftBusy, style, ...trigger },
  ref,
) {
  const { t: tr } = useTranslation("collab");
  // An AI draft on its way out (Undo send) is not offered again meanwhile.
  const aiDraftHeld = useHeldSends((s) => !!t.ai_draft && !!s[t.ai_draft.draft_id]);
  const reduced = useReducedMotion();
  const motionProps = rowMotion(reduced);
  const who = participantsLine(t.participants, ownEmails, tr("list.me")) || tr("list.me");
  const subject = t.subject || tr("list.noSubject");
  const showCheck = selecting || selected;
  // On the inner row: the motion wrapper's own drag props are its gestures, not the browser's.
  const drag = onDragOut ? { draggable: true, onDragStart: (e: DragEvent<HTMLDivElement>) => onDragOut(t, e) } : undefined;

  const check = (
    <Checkbox
      checked={selected}
      aria-label={tr("list.select", { name: who })}
      className="group-hover/lead:border-fg-3"
      onClick={(e) => {
        e.stopPropagation();
        if (e.shiftKey) {
          e.preventDefault();
          onToggle(t, true);
        }
      }}
      onCheckedChange={() => onToggle(t, false)}
    />
  );

  // The row leads with who wrote: their avatar, the account's colour on its corner, and the
  // checkbox in its place on hover or while selecting.
  const sender = t.participants.find((p) => !ownEmails.has(normEmail(p.email))) ?? t.participants[0];
  const face = (size: "lg" | "xl") => (
    <span className={cn("relative flex shrink-0 items-center justify-center", size === "xl" ? "size-10" : "size-8")}>
      <span className={cn("relative flex transition-opacity duration-100", showCheck ? "opacity-0" : "md:group-hover:opacity-0")}>
        <Avatar name={sender?.name || sender?.email || who} src={sender ? pictures?.get(normEmail(sender.email)) : undefined} size={size} />
        {accountColor && (
          <span className="absolute -bottom-0.5 -right-0.5 flex rounded-full ring-2 ring-surface">
            <AccountDot color={accountColor} className="size-2" title={accountName} />
          </span>
        )}
      </span>
      <span
        className={cn(
          "absolute inset-0 flex items-center justify-center transition-opacity duration-100",
          showCheck ? "opacity-100" : "pointer-events-none opacity-0 md:group-hover:pointer-events-auto md:group-hover:opacity-100",
        )}
      >
        {check}
      </span>
    </span>
  );
  const unreadDot = <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", t.unread ? "bg-tone-blue-solid" : "bg-transparent")} />;
  // Everything before the sender's name selects rather than opens (GH#692): the row's edge, the unread
  // dot, the picture (the checkbox in its place) and the space up to the name. A click just beside the
  // small checkbox while picking several no longer opens the conversation, Shift extends the range as
  // on the checkbox, and on a phone, with no hover to show the checkbox, a tap on the picture selects.
  // The checkbox stays the accessible control; this is a larger target for the pointer.
  const lead = (className: string, children: ReactNode) => (
    <span
      data-row-select=""
      onMouseDown={(e) => e.shiftKey && e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(t, e.shiftKey);
      }}
      className={cn("group/lead relative flex shrink-0 self-stretch", className)}
    >
      {children}
    </span>
  );

  const star = (
    <button
      type="button"
      aria-label={t.starred ? tr("list.unstar") : tr("list.star")}
      aria-pressed={t.starred}
      disabled={!onAction}
      onClick={(e) => {
        e.stopPropagation();
        onAction?.(t, t.starred ? "unstar" : "star");
      }}
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-sm outline-none transition-[color,transform] duration-150 focus-visible:shadow-[0_0_0_2px_var(--focus)] active:scale-90 disabled:pointer-events-none",
        t.starred ? "text-tone-amber" : "text-fg-4 opacity-0 hover:text-fg-2 group-hover:opacity-100 focus-visible:opacity-100",
      )}
    >
      <Star className={cn("size-3.5", t.starred && "fill-current")} />
    </button>
  );

  const marks = (
    <>
      {t.has_attachments && (
        <Tooltip content={tr("list.attachments")}>
          <Paperclip className="size-3 shrink-0 text-fg-4" aria-label={tr("list.attachments")} />
        </Tooltip>
      )}
      {t.shared && (
        <Tooltip content={tr("list.sharedOn")}>
          <Users className="size-3 shrink-0 text-fg-4" aria-label={tr("list.sharedOn")} />
        </Tooltip>
      )}
      {t.comment_count > 0 && (
        <Tooltip content={tr("list.comments", { count: t.comment_count })}>
          <span className="mono flex shrink-0 items-center gap-0.5 text-[10.5px] text-fg-4">
            <MessageSquare className="size-3" />
            {t.comment_count}
          </span>
        </Tooltip>
      )}
    </>
  );

  const assignees = t.assignees.length > 0 && (
    <Tooltip content={tr("list.assignedTo", { names: t.assignees.map((a) => a.name).join(", ") })}>
      <span className="flex shrink-0">
        <AvatarStack size="xs" max={2} people={t.assignees.map((a) => ({ id: a.id, name: a.name, avatar: a.avatar_url }))} />
      </span>
    </Tooltip>
  );

  // Written to one of the account's aliases: which one.
  const alias = t.to_address ? (
    <Tooltip key="alias" content={tr("list.toAlias", { email: t.to_address })}>
      <span className="mono inline-flex h-[18px] max-w-[180px] shrink-0 items-center truncate rounded-sm bg-tone-blue-soft px-1.5 text-[10.5px] text-tone-blue" data-ph-mask>
        {t.to_address}
      </span>
    </Tooltip>
  ) : null;
  const tab = category ? (
    <span key="category" className={cn("inline-flex h-[18px] max-w-[120px] shrink-0 items-center rounded-sm px-1.5 text-[10.5px] font-medium", tone[categoryTone(category)].chip)}>
      <span className="truncate">{category.name}</span>
    </span>
  ) : null;
  const pills = [tab, alias, ...labels.slice(0, compact ? 2 : 3).map((l) => <LabelPill key={l.id} name={l.name} color={l.color} />)];

  const snoozing = !!(onAction && handling && onSnooze);
  const end = (
    // Room for the hover buttons, so they never cover the marks beside them (Done and Snooze with Handling on).
    <span className={cn("relative flex shrink-0 items-center justify-end", compact ? "h-4" : "h-6", snoozing ? "min-w-[130px]" : onAction && handling ? "min-w-[104px]" : compact ? "min-w-[52px]" : "min-w-[72px]")}>
      <span className={cn("flex items-center gap-2 transition-opacity duration-100", onAction && "md:group-hover:opacity-0 md:group-focus-within:opacity-0")}>
        {!compact && assignees}
        <time
          dateTime={t.last_message_at}
          title={fullDate(t.last_message_at)}
          className={cn("mono whitespace-nowrap text-right tabular-nums", compact ? "text-[10.5px]" : "text-[11px]", t.unread ? "font-medium text-fg-2" : "text-fg-4")}
        >
          {relShort(t.last_message_at)}
        </time>
      </span>
      {onAction && (
        <span className="pointer-events-none absolute inset-y-0 right-0 hidden items-center gap-0.5 opacity-0 transition-opacity duration-100 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 md:flex">
          <Quick label={tr("action.archive")} shortcut="e" onClick={() => onAction(t, "archive")}>
            <Archive />
          </Quick>
          <Quick label={tr("action.trash")} shortcut="#" onClick={() => onAction(t, "trash")}>
            <Trash2 />
          </Quick>
          <Quick label={t.unread ? tr("action.read") : tr("action.unread")} shortcut={t.unread ? "shift i" : "shift u"} onClick={() => onAction(t, t.unread ? "read" : "unread")}>
            {t.unread ? <MailOpen /> : <Mail />}
          </Quick>
          {snoozing && (
            // Clicks in the picker (portalled, but inside the row in React's tree) must not open the conversation.
            <span className="flex" onClick={(e) => e.stopPropagation()}>
              <SnoozeMenu
                onSnooze={(at) => onSnooze!(t, at)}
                trigger={
                  <Tooltip content={tr("action.snooze")}>
                    <button type="button" aria-label={tr("action.snooze")} className={quickClass}>
                      <AlarmClock />
                    </button>
                  </Tooltip>
                }
              />
            </span>
          )}
          {handling && (
            <Quick label={t.needs_action ? tr("action.done") : tr("action.needsAction")} onClick={() => onAction(t, t.needs_action ? "done" : "needs_action")}>
              {t.needs_action ? <CircleCheck /> : <CircleDot />}
            </Quick>
          )}
        </span>
      )}
    </span>
  );

  return (
    <motion.div
      ref={ref}
      role="option"
      aria-selected={active}
      data-thread-id={t.id}
      data-focused={focused || undefined}
      tabIndex={-1}
      onClick={() => onOpen(t)}
      onMouseEnter={() => onHover?.(t)}
      {...trigger}
      style={style}
      {...motionProps}
      className="relative z-[1] shrink-0 overflow-hidden outline-none"
    >
      {compact ? (
        <div
          {...drag}
          className={cn(
            "group relative mx-2 my-px flex cursor-pointer rounded-lg pr-3 transition-colors duration-100",
            active ? "bg-active" : selected ? "bg-hover" : focused ? "bg-sunken" : "hover:bg-sunken",
          )}
        >
          {/* Its target reaches back over the row's margin to the list's edge. */}
          {lead(
            "items-start gap-2.5 py-3 pl-2 pr-2.5 before:absolute before:inset-y-0 before:-left-2 before:w-2 before:content-['']",
            <>
              <span className="flex h-8 items-center">{unreadDot}</span>
              {face("lg")}
            </>,
          )}
          <div className="min-w-0 flex-1 py-3">
            <div className="flex items-center gap-1.5">
              <span className={cn("min-w-0 truncate text-[13px]", t.unread ? "font-semibold text-fg" : "font-medium text-fg-2")} data-ph-mask>
                {who}
              </span>
              {t.message_count > 1 && <span className="mono shrink-0 text-[10.5px] text-fg-4">{t.message_count}</span>}
              <span className="flex-1" />
              {t.starred && star}
              {end}
            </div>
            <div className={cn("mt-0.5 truncate text-[13px]", t.unread ? "font-medium text-fg" : "text-fg-2")} data-ph-mask>
              {subject}
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-fg-4" data-ph-mask>
                {tidySnippet(t.snippet)}
              </span>
              {pills}
              {marks}
              {assignees}
            </div>
          </div>
        </div>
      ) : (
        // Two lines with room to breathe: who and when, then what it is about.
        <div
          {...drag}
          className={cn(
            "group relative flex h-[68px] cursor-pointer items-center rounded-xl pr-4 transition-colors duration-100",
            active ? "bg-active" : selected ? "bg-hover" : focused ? "bg-sunken" : "hover:bg-sunken",
          )}
        >
          {lead(
            "items-center gap-3.5 pl-2 pr-3.5",
            <>
              {unreadDot}
              {face("xl")}
            </>,
          )}
          <div className="min-w-0 flex-1">
            <div className="flex h-6 items-center gap-2">
              <span className={cn("min-w-0 truncate text-[14px] tracking-[-0.01em]", t.unread ? "font-semibold text-fg" : "font-medium text-fg-2")} data-ph-mask>
                {who}
              </span>
              {t.message_count > 1 && <span className="mono shrink-0 text-[10.5px] text-fg-4">{t.message_count}</span>}
              {pills}
              <span className="flex-1" />
              {marks}
              {star}
              {end}
            </div>
            <div className="flex min-w-0 items-baseline gap-2 pr-10 text-[13.5px] leading-[22px]">
              <span className={cn("max-w-[60%] shrink-0 truncate", t.unread ? "font-medium text-fg" : "text-fg-2")} data-ph-mask>
                {subject}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-4" data-ph-mask>
                {tidySnippet(t.snippet)}
              </span>
            </div>
          </div>
        </div>
      )}
      {t.ai_draft && onDraft && !aiDraftHeld && <AIDraftStrip t={t} busy={draftBusy} onDraft={onDraft} />}
    </motion.div>
  );
});

export type ThreadRowMenuProps = {
  /** The right-click menu's items for this row (and the selection it is in); left out, no menu. */
  menu?: (t: MailThread) => ReactNode;
  /** Where the menu opened: a picker an item opens shows there. */
  onMenuPoint?: (x: number, y: number) => void;
  onMenuCloseFocus?: (e: Event) => void;
};

/**
 * The row with its menu inside the memo: given stable callbacks, moving the focus redraws only
 * the rows whose own props changed, not every row's menu trigger.
 */
export const ThreadRow = memo(function ThreadRowWithMenu({ menu, onMenuPoint, onMenuCloseFocus, ...row }: ThreadRowProps & ThreadRowMenuProps) {
  if (!menu) return <Row {...row} />;
  return (
    <ThreadMenu thread={row.thread} render={menu} onPoint={onMenuPoint} onCloseAutoFocus={onMenuCloseFocus}>
      <Row {...row} />
    </ThreadMenu>
  );
});
