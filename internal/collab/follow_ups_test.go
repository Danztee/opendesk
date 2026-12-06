package collab

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/useopendesk/opendesk/internal/email"
)

func TestFollowUpDueSkipsWeekends(t *testing.T) {
	ny, _ := time.LoadLocation("America/New_York")
	// Thursday 10:00 in New York + 48h is Saturday 10:00: Monday 10:00 when skipping weekends.
	thu := time.Date(2026, 12, 3, 10, 0, 0, 0, ny)
	if got, want := followUpDue(thu, 48, "America/New_York", true), time.Date(2026, 12, 7, 10, 0, 0, 0, ny); !got.Equal(want) {
		t.Fatalf("Saturday: %v, want %v", got.In(ny), want)
	}
	if got, want := followUpDue(thu, 72, "America/New_York", true), time.Date(2026, 12, 7, 10, 0, 0, 0, ny); !got.Equal(want) {
		t.Fatalf("Sunday: %v, want %v", got.In(ny), want)
	}
	if got, want := followUpDue(thu, 48, "America/New_York", false), thu.Add(48*time.Hour); !got.Equal(want) {
		t.Fatalf("weekends kept: %v, want %v", got, want)
	}
	if got, want := followUpDue(thu, 24, "America/New_York", true), thu.Add(24*time.Hour); !got.Equal(want) {
		t.Fatalf("Friday: %v, want %v", got, want)
	}
	// Late Friday in New York is already Saturday in UTC: the person's clock decides.
	fri := time.Date(2026, 12, 4, 21, 0, 0, 0, ny)
	if got := followUpDue(fri, 0, "America/New_York", true); !got.Equal(fri) {
		t.Fatalf("Friday night moved: %v", got.In(ny))
	}
	if got := followUpDue(fri, 0, "Not/AZone", true); !got.Equal(fri.Add(48 * time.Hour)) {
		t.Fatalf("unknown zone is UTC: %v", got)
	}
}

// followUpRows is the thread's follow-ups by step: status and the message each follows.
type followUpState struct {
	ID       uuid.UUID
	Step     int
	Status   string
	Reason   string
	After    uuid.UUID
	DueAt    time.Time
	SentMsg  *uuid.UUID
	BodyHTML string
}

func (w *world) followUps(tid uuid.UUID) []followUpState {
	w.t.Helper()
	rows, err := w.d.DB.Pool.Query(w.ctx, `SELECT id, step, status, reason, after_message_id, due_at, sent_message_id, body_html
		FROM collab_follow_ups WHERE thread_id = $1 ORDER BY created_at, step`, tid)
	if err != nil {
		w.t.Fatal(err)
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (followUpState, error) {
		var x followUpState
		return x, r.Scan(&x.ID, &x.Step, &x.Status, &x.Reason, &x.After, &x.DueAt, &x.SentMsg, &x.BodyHTML)
	})
	if err != nil {
		w.t.Fatal(err)
	}
	return list
}

// makeDue makes the thread's scheduled follow-ups due, the account synced since, and
// hands them to the send job as collab.follow_ups_due does.
func (w *world) makeDue(a *accountRow, tid uuid.UUID) []followUpState {
	w.t.Helper()
	mustExec(w.t, w.d, `UPDATE collab_follow_ups SET due_at = now() - interval '1 minute' WHERE thread_id = $1 AND status = 'scheduled'`, tid)
	mustExec(w.t, w.d, `UPDATE collab_accounts SET last_synced_at = now() WHERE id = $1`, a.ID)
	if err := w.s.queueDueFollowUps(w.ctx); err != nil {
		w.t.Fatal(err)
	}
	var due []followUpState
	for _, f := range w.followUps(tid) {
		if f.Status == FollowUpSending {
			due = append(due, f)
		}
	}
	return due
}

func TestAPIFollowUps(t *testing.T) {
	w := newWorld(t)
	// A private account: follow-ups need no handling.
	a := w.account(w.agent, ProviderGoogle, VisibilityPrivate, Audience{})
	inbox := w.folder(a, RoleInbox)
	tid, mid := w.seedThread(a, "Quote", inbox)
	fake := &fakeProvider{}
	w.useFake(fake)
	srv := w.api(w.agent)
	path := srv.URL + "/v1/collab/messages?follow_up_hours=48&time_zone=America/Denver"
	body := map[string]any{"account_id": a.ID, "mode": "reply", "message_id": mid,
		"to": []string{"frank@example.com"}, "cc": []string{"cara@example.com"}, "bcc": []string{"hidden@example.com"},
		"subject": "Re: Quote", "body_html": "<p>Here is the quote.</p>"}

	// No follow-up text yet: refused before anything is sent.
	var problem struct{ Code string }
	if st := doJSON(t, "POST", path, body, &problem); st != 422 || problem.Code != "follow_up_not_set_up" || len(fake.sent) != 0 {
		t.Fatalf("not set up: %d %+v, sends %d", st, problem, len(fake.sent))
	}
	var settings FollowUpSettings
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/follow-up-settings", map[string]any{"second_html": "<p>Second</p>"}, nil); st != 422 {
		t.Fatalf("second without first: %d", st)
	}
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/follow-up-settings", map[string]any{
		"first_html": "<p>Just checking in on the quote below.</p><script>x()</script>", "second_html": "<p>Last nudge.</p>",
		"second_after_hours": 96, "skip_weekends": false}, &settings); st != 200 || !settings.Configured ||
		strings.Contains(settings.FirstHTML, "script") || settings.SecondAfterHours != 96 {
		t.Fatalf("settings: %d %+v", st, settings)
	}
	if st := doJSON(t, "POST", srv.URL+"/v1/collab/messages?follow_up_hours=721", body, nil); st != 422 || len(fake.sent) != 0 {
		t.Fatalf("too late: %d, sends %d", st, len(fake.sent))
	}

	var sent MailMessage
	before := time.Now()
	if st := doJSON(t, "POST", path, body, &sent); st != 200 || sent.ThreadID != tid {
		t.Fatalf("send: %d %+v", st, sent)
	}
	list := w.followUps(tid)
	if len(list) != 1 || list[0].Status != FollowUpScheduled || list[0].After != sent.ID || list[0].Step != 1 ||
		list[0].DueAt.Before(before.Add(48*time.Hour-time.Minute)) || list[0].DueAt.After(time.Now().Add(48*time.Hour)) {
		t.Fatalf("scheduled: %+v", list)
	}
	var detail MailThreadDetail
	if st := doJSON(t, "GET", srv.URL+"/v1/collab/threads/"+tid.String(), nil, &detail); st != 200 || detail.FollowUp == nil ||
		!detail.FollowUp.Mine || detail.FollowUp.ID != list[0].ID || detail.FollowUp.By == nil ||
		!strings.Contains(detail.FollowUp.BodyHTML, "Just checking in") || strings.Contains(detail.FollowUp.BodyHTML, "script") {
		t.Fatalf("thread follow-up: %d %+v", st, detail.FollowUp)
	}

	// Editing the texts later changes no scheduled follow-up.
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/follow-up-settings", map[string]any{"first_html": "<p>Changed</p>"}, nil); st != 200 {
		t.Fatalf("edit: %d", st)
	}

	// Due, nobody wrote: it goes out as a reply from the same address to the same To and Cc.
	due := w.makeDue(a, tid)
	if len(due) != 1 {
		t.Fatalf("due: %+v", w.followUps(tid))
	}
	if err := w.s.sendFollowUp(w.ctx, w.wid, due[0].ID, false); err != nil {
		t.Fatal(err)
	}
	if len(fake.sent) != 2 {
		t.Fatalf("sends: %d", len(fake.sent))
	}
	pm, err := email.ParseMail(fake.sent[1])
	if err != nil {
		t.Fatal(err)
	}
	to, cc := addressList(pm, "To"), addressList(pm, "Cc")
	if pm.Subject != "Re: Quote" || !strings.EqualFold(pm.FromAddr, a.Email) || bare(pm.InReplyTo) != sentMessageID(t, w, sent.ID) ||
		len(to) != 1 || to[0].Email != "frank@example.com" || len(cc) != 1 || cc[0].Email != "cara@example.com" ||
		len(addressList(pm, "Bcc")) != 0 {
		t.Fatalf("follow-up headers: subject %q from %q in-reply-to %q to %+v cc %+v", pm.Subject, pm.FromAddr, pm.InReplyTo, to, cc)
	}
	if !strings.Contains(pm.HTML, "Just checking in on the quote below.") || !strings.Contains(pm.HTML, "Here is the quote.") ||
		!strings.Contains(pm.HTML, "wrote:") || strings.Contains(pm.HTML, "Changed") {
		t.Fatalf("follow-up body:\n%s", pm.HTML)
	}
	list = w.followUps(tid)
	if len(list) != 2 || list[0].Status != FollowUpSent || list[0].SentMsg == nil || list[1].Status != FollowUpScheduled ||
		list[1].Step != 2 || list[1].After != *list[0].SentMsg || !strings.Contains(list[1].BodyHTML, "Last nudge") {
		t.Fatalf("after the first: %+v", list)
	}

	// A reply from someone else before the second: replied, nothing sent.
	p, err := w.s.newPass(w.ctx, w.d.DB.Pool, a)
	if err != nil {
		t.Fatal(err)
	}
	reply := testMail{from: "Frank <frank@example.com>", to: a.Email, subject: "Re: Quote", msgID: "answer@example.com",
		inReplyTo: sentMessageID(t, w, *list[0].SentMsg), body: "Looks good", date: time.Now()}.raw()
	if err := p.batch(w.ctx, func(tx pgx.Tx) error {
		_, err := p.insert(w.ctx, tx, &newMessage{RemoteID: "answer", Raw: reply, Date: time.Now(),
			State: state{FolderIDs: []uuid.UUID{inbox.ID}, Unread: true}, ThreadID: &tid})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if list = w.followUps(tid); list[1].Status != FollowUpReplied {
		t.Fatalf("replied: %+v", list)
	}
	if due := w.makeDue(a, tid); len(due) != 0 || len(fake.sent) != 2 {
		t.Fatalf("after a reply: due %+v, sends %d", due, len(fake.sent))
	}
	if st := doJSON(t, "DELETE", srv.URL+"/v1/collab/follow-ups/"+list[1].ID.String(), nil, nil); st != 409 {
		t.Fatalf("cancel an ended one: %d", st)
	}

	// Mine, newest outcomes first.
	var mine struct {
		FollowUps []FollowUp `json:"follow_ups"`
	}
	if st := doJSON(t, "GET", srv.URL+"/v1/collab/follow-ups", nil, &mine); st != 200 || len(mine.FollowUps) != 2 ||
		mine.FollowUps[0].Status != FollowUpReplied || mine.FollowUps[1].Status != FollowUpSent || mine.FollowUps[0].Subject == "" {
		t.Fatalf("list: %d %+v", st, mine)
	}
	if st := doJSON(t, "GET", w.api(w.agent2).URL+"/v1/collab/follow-ups", nil, &mine); st != 200 || len(mine.FollowUps) != 0 {
		t.Fatalf("someone else's list: %d %+v", st, mine)
	}
}

// sentMessageID is a stored message's Message-ID.
func sentMessageID(t *testing.T, w *world, id uuid.UUID) string {
	t.Helper()
	var v string
	if err := w.d.DB.Pool.QueryRow(w.ctx, `SELECT message_id FROM collab_messages WHERE id = $1`, id).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestFollowUpStopsAndFails(t *testing.T) {
	w := newWorld(t)
	a := w.account(w.agent, ProviderGoogle, VisibilityShared, Audience{Everyone: true})
	tid, mid := w.seedThread(a, "Order", w.folder(a, RoleInbox))
	fake := &fakeProvider{}
	w.useFake(fake)
	srv := w.api(w.agent)
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/follow-up-settings", map[string]any{"first_html": "<p>Any news?</p>"}, nil); st != 200 {
		t.Fatalf("settings: %d", st)
	}
	send := func() MailMessage {
		t.Helper()
		var m MailMessage
		body := map[string]any{"account_id": a.ID, "mode": "reply", "message_id": mid, "to": []string{"frank@example.com"},
			"subject": "Re: Order", "body_html": "<p>Confirmed</p>"}
		if st := doJSON(t, "POST", srv.URL+"/v1/collab/messages?follow_up_hours=24", body, &m); st != 200 {
			t.Fatalf("send: %d %+v", st, m)
		}
		return m
	}

	// Writing again stops the earlier follow-up; cancelling stops the new one.
	send()
	send()
	list := w.followUps(tid)
	if len(list) != 2 || list[0].Status != FollowUpStopped || list[1].Status != FollowUpScheduled {
		t.Fatalf("wrote again: %+v", list)
	}
	// A teammate who sees the conversation can cancel it, as answering would.
	if st := doJSON(t, "DELETE", w.api(w.agent2).URL+"/v1/collab/follow-ups/"+list[1].ID.String(), nil, nil); st != 204 {
		t.Fatalf("cancel: %d", st)
	}
	if list = w.followUps(tid); list[1].Status != FollowUpCancelled {
		t.Fatalf("cancelled: %+v", list)
	}
	if st := doJSON(t, "DELETE", w.api(w.viewer).URL+"/v1/collab/follow-ups/"+list[1].ID.String(), nil, nil); st != 403 {
		t.Fatalf("viewer cancel: %d", st)
	}

	// A message that came in without the sync's hook (stored meanwhile): checked again before sending.
	send()
	mustExec(t, w.d, `INSERT INTO collab_messages (id, workspace_id, account_id, thread_id, remote_id, message_id, from_addr, subject, sent_at)
		VALUES ($1, $2, $3, $4, 'late', 'late@example.com', '{"name":"Frank","email":"frank@example.com"}', 'Re: Order', now() + interval '1 second')`,
		uuid.New(), w.wid, a.ID, tid)
	due := w.makeDue(a, tid)
	if len(due) != 1 {
		t.Fatalf("due: %+v", w.followUps(tid))
	}
	if err := w.s.sendFollowUp(w.ctx, w.wid, due[0].ID, false); err != nil {
		t.Fatal(err)
	}
	if list = w.followUps(tid); list[len(list)-1].Status != FollowUpReplied || len(fake.sent) != 3 {
		t.Fatalf("answered meanwhile: %+v, sends %d", list, len(fake.sent))
	}

	// Not synced since it was due: it waits for a sync instead of sending blind.
	send()
	mustExec(t, w.d, `UPDATE collab_follow_ups SET due_at = now() - interval '1 minute' WHERE thread_id = $1 AND status = 'scheduled'`, tid)
	mustExec(t, w.d, `UPDATE collab_accounts SET last_synced_at = now() - interval '1 hour' WHERE id = $1`, a.ID)
	if err := w.s.queueDueFollowUps(w.ctx); err != nil {
		t.Fatal(err)
	}
	list = w.followUps(tid)
	last := list[len(list)-1]
	var snooze *river.JobSnoozeError
	if err := w.s.sendFollowUp(w.ctx, w.wid, last.ID, false); !errors.As(err, &snooze) {
		t.Fatalf("not synced: %v", err)
	}
	if len(fake.sent) != 4 {
		t.Fatalf("sent before a sync: %d", len(fake.sent))
	}

	// The member left: it fails with a reason and is not sent.
	mustExec(t, w.d, `UPDATE collab_accounts SET last_synced_at = now() WHERE id = $1`, a.ID)
	mustExec(t, w.d, `DELETE FROM members WHERE workspace_id = $1 AND user_id = $2`, w.wid, w.agent.UserID)
	if err := w.s.sendFollowUp(w.ctx, w.wid, last.ID, false); err != nil {
		t.Fatal(err)
	}
	list = w.followUps(tid)
	if f := list[len(list)-1]; f.Status != FollowUpFailed || !strings.Contains(f.Reason, "no longer a member") || len(fake.sent) != 4 {
		t.Fatalf("left: %+v, sends %d", f, len(fake.sent))
	}
}
