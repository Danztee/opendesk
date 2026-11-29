package billing_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/billing"
	"github.com/useopendesk/opendesk/internal/plan"
)

func (e *env) setComplimentary(wid uuid.UUID, c *plan.Complimentary) {
	e.t.Helper()
	if err := plan.SetComplimentary(context.Background(), e.d.DB.Pool, wid, c); err != nil {
		e.t.Fatal(err)
	}
}

func (r resp) obj(path ...string) map[string]any {
	var v any = r.Body
	for _, p := range path {
		m, _ := v.(map[string]any)
		v = m[p]
	}
	m, _ := v.(map[string]any)
	return m
}

func TestPremiumCheckout(t *testing.T) {
	e := newEnv(t, true)
	owner := e.signup("owner")
	wid := owner.newWorkspace("Acme")

	// Free has no Collab; both paid plans' prices show.
	b := owner.do("GET", "/v1/billing", nil)
	if b.str("plan") != "free" || b.Body["collab_enabled"] != false || b.Body["complimentary"] != nil ||
		b.num("prices", "premium_month", "unit_amount") != 2500 || b.num("prices", "premium_year", "unit_amount") != 25000 {
		t.Fatalf("new workspace: %s", b.Raw)
	}
	expect(t, owner.do("POST", "/v1/billing/checkout", map[string]any{"plan": "premium", "interval": "year"}), 200, "")
	if f := e.fake.lastSession(); f.Get("line_items[0][price]") != "price_premium_y" || f.Get("metadata[plan]") != "premium" {
		t.Fatalf("yearly premium checkout: %v", f)
	}
	expect(t, owner.do("POST", "/v1/billing/checkout", map[string]any{"plan": "premium"}), 200, "")
	f := e.fake.lastSession()
	if f.Get("line_items[0][price]") != "price_premium" || f.Get("metadata[plan]") != "premium" ||
		f.Get("subscription_data[metadata][plan]") != "premium" || f.Get("line_items[0][quantity]") != "1" {
		t.Fatalf("premium checkout: %v", f)
	}
	// opendesk is the seller: checkout never hands the sale to Stripe Managed Payments.
	for k := range f {
		if strings.HasPrefix(k, "managed_payments") {
			t.Fatalf("checkout asks for managed payments: %v", f)
		}
	}
	expect(t, owner.do("POST", "/v1/billing/checkout", map[string]any{"plan": "collab"}), 422, "")
	// Pro still opens on the pro price.
	expect(t, owner.do("POST", "/v1/billing/checkout", nil), 200, "")
	if f := e.fake.lastSession(); f.Get("line_items[0][price]") != "price_pro" || f.Get("metadata[plan]") != "pro" {
		t.Fatalf("pro checkout: %v", f)
	}

	// The webhook maps the premium price to Premium.
	cus := e.scalar(`SELECT stripe_customer_id FROM subscriptions WHERE workspace_id = $1`, wid).(string)
	sub := e.fake.addSub(cus, wid.String(), 1)
	e.fake.setPrice(sub.ID, "price_premium", "month")
	expect(t, e.event("evt_premium_sub", "customer.subscription.created", e.fake.subJSON(sub.ID)), 200, "")
	b = owner.do("GET", "/v1/billing", nil)
	if b.str("plan") != "premium" || b.str("subscription_plan") != "premium" || b.str("status") != "active" || b.Body["collab_enabled"] != true ||
		b.num("ai", "monthly_usd") != 15 || b.num("limits", "max_mailboxes") != 0 || b.num("limits", "max_members") != 0 {
		t.Fatalf("premium plan: %s", b.Raw)
	}
	ent, err := e.d.Plan.Entitlements(context.Background(), e.d.DB.Pool, wid)
	if err != nil || ent.Plan != plan.Premium || !ent.Collab || ent.CollabStorageBytes != plan.PremiumCollabStorageBytesPerSeat ||
		ent.ImportBytes != plan.PremiumImportBytesPerSeat {
		t.Fatalf("entitlements: %+v %v", ent, err)
	}
	if n := e.count(`SELECT count(*) FROM audit_logs WHERE workspace_id = $1 AND action = 'billing.subscribed'`, wid); n != 1 {
		t.Fatalf("billing.subscribed audit rows: %d", n)
	}
	expect(t, owner.do("POST", "/v1/billing/checkout", map[string]any{"plan": "premium"}), 409, "already_subscribed")
	expect(t, owner.do("POST", "/v1/billing/checkout", nil), 409, "already_subscribed")

	// Seats sync on Premium like on Pro.
	agent := e.signup("agent")
	expect(t, owner.invite(agent.email, "agent"), 201, "")
	expect(t, agent.do("POST", "/v1/invitations/accept", map[string]any{"token": e.inviteToken(agent.email)}), 200, "")
	if err := billing.RunSyncSeats(context.Background(), e.d, wid); err != nil {
		t.Fatal(err)
	}
	if s := e.fake.sub(sub.ID); s.Quantity != 2 || s.PriceID != "price_premium" {
		t.Fatalf("premium seat sync: %+v", s)
	}
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "premium" || b.num("seats") != 2 || b.num("ai", "monthly_usd") != 30 {
		t.Fatalf("premium after seat sync: %s", b.Raw)
	}

	// Canceled: back to free, without Collab.
	e.fake.setStatus(sub.ID, "canceled")
	expect(t, e.event("evt_premium_del", "customer.subscription.deleted", e.fake.subJSON(sub.ID)), 200, "")
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "free" || b.Body["collab_enabled"] != false {
		t.Fatalf("premium canceled: %s", b.Raw)
	}
}

// TestProHasCollab: Collab comes with Pro, at Pro's storage allowance.
func TestProHasCollab(t *testing.T) {
	e := newEnv(t, true)
	owner, wid, _ := proWorkspace(t, e)
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "pro" || b.Body["collab_enabled"] != true || b.num("ai", "monthly_usd") != 10 {
		t.Fatalf("pro: %s", b.Raw)
	}
	ent, err := e.d.Plan.Entitlements(context.Background(), e.d.DB.Pool, wid)
	if err != nil || !ent.Collab || ent.CollabStorageBytes != plan.ProCollabStorageBytesPerSeat {
		t.Fatalf("pro entitlements: %+v %v", ent, err)
	}
	if err := e.d.Plan.RequireCollab(context.Background(), e.d.DB.Pool, wid); err != nil {
		t.Fatalf("pro collab refused: %v", err)
	}
	free := e.signup("free")
	fwid := free.newWorkspace("Free")
	if err := e.d.Plan.RequireCollab(context.Background(), e.d.DB.Pool, fwid); err != plan.ErrCollab {
		t.Fatalf("free collab: %v", err)
	}
}

func TestChangePlan(t *testing.T) {
	e := newEnv(t, true)
	owner, wid, sub := proWorkspace(t, e)

	free := e.signup("free")
	free.newWorkspace("Free")
	expect(t, free.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "pro"}), 409, "no_subscription")

	expect(t, owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "pro"}), 409, "already_on_plan")
	expect(t, owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "collab"}), 422, "")

	r := owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "premium"})
	expect(t, r, 200, "")
	if r.str("plan") != "premium" || r.Body["collab_enabled"] != true || r.num("ai", "monthly_usd") != 15 {
		t.Fatalf("after change to premium: %s", r.Raw)
	}
	if s := e.fake.sub(sub.ID); s.PriceID != "price_premium" || s.Quantity != 1 {
		t.Fatalf("stripe item: %+v", s)
	}
	f := e.fake.itemForms[len(e.fake.itemForms)-1]
	if f.Get("price") != "price_premium" || f.Get("proration_behavior") != "create_prorations" || f.Get("quantity") != "1" {
		t.Fatalf("item update: %v", f)
	}
	if n := e.count(`SELECT count(*) FROM audit_logs WHERE workspace_id = $1 AND action = 'billing.plan_changed'`, wid); n != 1 {
		t.Fatalf("billing.plan_changed audit rows: %d", n)
	}
	// The webhook that follows finds the change applied.
	expect(t, e.event("evt_plan_changed", "customer.subscription.updated", e.fake.subJSON(sub.ID)), 200, "")
	if n := e.count(`SELECT count(*) FROM audit_logs WHERE workspace_id = $1 AND action IN ('billing.plan_changed', 'billing.updated')`, wid); n != 1 {
		t.Fatalf("audit rows after the webhook: %d", n)
	}
	expect(t, owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "premium"}), 409, "already_on_plan")

	// And back to pro, which keeps Collab.
	r = owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "pro"})
	expect(t, r, 200, "")
	if r.str("plan") != "pro" || r.Body["collab_enabled"] != true || r.num("ai", "monthly_usd") != 10 || e.fake.sub(sub.ID).PriceID != "price_pro" {
		t.Fatalf("after change to pro: %s", r.Raw)
	}
	if n := e.count(`SELECT count(*) FROM audit_logs WHERE workspace_id = $1 AND action = 'billing.plan_changed'`, wid); n != 2 {
		t.Fatalf("billing.plan_changed audit rows: %d", n)
	}

	// A plan change made in the portal arrives by webhook.
	e.fake.setPrice(sub.ID, "price_premium", "month")
	expect(t, e.event("evt_portal_change", "customer.subscription.updated", e.fake.subJSON(sub.ID)), 200, "")
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "premium" {
		t.Fatalf("portal change: %s", b.Raw)
	}
}

func TestComplimentaryPlan(t *testing.T) {
	e := newEnv(t, true)
	owner := e.signup("owner")
	wid := owner.newWorkspace("Acme")
	e.setComplimentary(wid, &plan.Complimentary{Plan: plan.Premium})

	b := owner.do("GET", "/v1/billing", nil)
	expect(t, b, 200, "")
	if b.str("plan") != "premium" || b.str("status") != "none" || b.num("limits", "max_mailboxes") != 0 || b.num("limits", "max_members") != 0 ||
		b.num("ai", "monthly_usd") != 15 || b.str("complimentary", "plan") != "premium" || b.obj("complimentary")["until"] != nil ||
		b.Body["collab_enabled"] != true || b.Body["subscription_plan"] != nil || b.num("prices", "premium_month", "unit_amount") != 2500 {
		t.Fatalf("complimentary: %s", b.Raw)
	}
	expect(t, owner.addMailbox("one@acme.test"), 201, "")
	expect(t, owner.addMailbox("two@acme.test"), 201, "")

	// The allowance is $15 per billed seat; viewers are free.
	agent := e.signup("agent")
	expect(t, owner.invite(agent.email, "agent"), 201, "")
	expect(t, agent.do("POST", "/v1/invitations/accept", map[string]any{"token": e.inviteToken(agent.email)}), 200, "")
	viewer := e.signup("viewer")
	expect(t, owner.invite(viewer.email, "viewer"), 201, "")
	expect(t, viewer.do("POST", "/v1/invitations/accept", map[string]any{"token": e.inviteToken(viewer.email)}), 200, "")
	if b := owner.do("GET", "/v1/billing", nil); b.num("ai", "monthly_usd") != 30 || b.num("billed_seats") != 2 {
		t.Fatalf("complimentary seats: %s", b.Raw)
	}
	// No subscription to change, but checkout stays open (to pay for it).
	expect(t, owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "premium"}), 409, "no_subscription")
	expect(t, owner.do("POST", "/v1/billing/checkout", map[string]any{"plan": "premium"}), 200, "")

	// Complimentary Pro is Pro.
	e.setComplimentary(wid, &plan.Complimentary{Plan: plan.Pro})
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "pro" || b.num("ai", "monthly_usd") != 20 || b.Body["collab_enabled"] != true {
		t.Fatalf("complimentary pro: %s", b.Raw)
	}

	// With an end date in the future it stays on; once it ends the workspace is free again.
	until := time.Now().Add(48 * time.Hour).UTC().Truncate(time.Second)
	e.setComplimentary(wid, &plan.Complimentary{Plan: plan.Premium, Until: &until})
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "premium" || b.str("complimentary", "until") == "" {
		t.Fatalf("complimentary until: %s", b.Raw)
	}
	if _, err := e.d.DB.Pool.Exec(context.Background(), `UPDATE subscriptions SET complimentary_until = now() - interval '1 minute' WHERE workspace_id = $1`, wid); err != nil {
		t.Fatal(err)
	}
	b = owner.do("GET", "/v1/billing", nil)
	if b.str("plan") != "free" || b.Body["complimentary"] != nil || b.Body["collab_enabled"] != false ||
		b.num("limits", "max_mailboxes") != 1 || b.num("ai", "monthly_usd") != 0.5 {
		t.Fatalf("complimentary ended: %s", b.Raw)
	}
}

// TestComplimentaryBelowSubscription: a complimentary plan lower than the subscription
// leaves the subscription's plan and seats.
func TestComplimentaryBelowSubscription(t *testing.T) {
	e := newEnv(t, true)
	owner, wid, sub := proWorkspace(t, e)
	e.fake.setPrice(sub.ID, "price_premium", "month")
	expect(t, e.event("evt_premium", "customer.subscription.updated", e.fake.subJSON(sub.ID)), 200, "")
	e.setComplimentary(wid, &plan.Complimentary{Plan: plan.Pro})
	if b := owner.do("GET", "/v1/billing", nil); b.str("plan") != "premium" || b.str("subscription_plan") != "premium" || b.num("ai", "monthly_usd") != 15 || b.str("complimentary", "plan") != "pro" {
		t.Fatalf("premium with complimentary pro: %s", b.Raw)
	}
}

func TestCollabSelfHosted(t *testing.T) {
	e := newEnv(t, false)
	owner := e.signup("owner")
	owner.newWorkspace("Self")
	b := owner.do("GET", "/v1/billing", nil)
	expect(t, b, 200, "")
	if b.str("plan") != "self_hosted" || b.Body["collab_enabled"] != true || b.Body["complimentary"] != nil {
		t.Fatalf("self-hosted collab: %s", b.Raw)
	}
	if b.obj("prices")["premium_month"] != nil {
		t.Fatalf("premium price on a self-hosted instance: %s", b.Raw)
	}
	expect(t, owner.do("POST", "/v1/billing/change-plan", map[string]any{"plan": "premium"}), 404, "billing_disabled")
}

// subJSON is a subscription as a webhook payload.
func (f *fakeStripe) subJSON(id string) map[string]any {
	s := f.sub(id)
	return s.json()
}
