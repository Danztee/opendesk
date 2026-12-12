package admin

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/useopendesk/opendesk/internal/crypto"
)

func TestAdminWorkspaceComplimentary(t *testing.T) {
	e := newEnv(t)
	owner := e.person("owner")
	r := owner.app.do("POST", "/v1/workspaces", map[string]any{"name": "Acme " + crypto.RandomString(4)})
	want(t, "create workspace", r, 201)
	wid := r.str("id")
	owner.app.workspace = wid
	support := e.signInAs(t, RoleSupport)
	viewer := e.signInAs(t, RoleViewer)
	path := "/v1/admin/workspaces/" + wid + "/complimentary"
	listed := func(filter string) bool {
		l := viewer.do("GET", "/v1/admin/workspaces?filter="+filter+"&q="+url.QueryEscape(owner.email), nil)
		want(t, "list "+filter, l, 200)
		return strings.Contains(string(l.Raw), wid)
	}
	collab := func(r resp) map[string]any { return r.Body["collab"].(map[string]any) }

	w := viewer.do("GET", "/v1/admin/workspaces/"+wid, nil)
	want(t, "get workspace", w, 200)
	// A free workspace has no complimentary plan and no Collab.
	if w.Body["complimentary"] != nil || collab(w)["enabled"] != false || collab(w)["accounts"] != 0.0 ||
		listed("complimentary") || !listed("free") {
		t.Fatalf("before: %s", w.Raw)
	}
	want(t, "viewer cannot change it", viewer.do("PUT", path, map[string]any{"plan": "premium"}), 403)

	// An end date is for a complimentary plan, in the future.
	past := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	future := time.Now().Add(72 * time.Hour).UTC().Truncate(time.Second)
	want(t, "until with none", support.do("PUT", path, map[string]any{"plan": "none", "until": future.Format(time.RFC3339)}), 422)
	want(t, "until in the past", support.do("PUT", path, map[string]any{"plan": "premium", "until": past}), 422)
	want(t, "until not a time", support.do("PUT", path, map[string]any{"plan": "premium", "until": "next week"}), 422)
	want(t, "unknown plan", support.do("PUT", path, map[string]any{"plan": "collab"}), 422)
	want(t, "long note", support.do("PUT", path, map[string]any{"plan": "pro", "note": strings.Repeat("x", 201)}), 422)

	// Complimentary Premium: the plan without paying, until the date.
	c := support.do("PUT", path, map[string]any{"plan": "premium", "until": future.Format(time.RFC3339), "note": "Beta customer"})
	want(t, "premium", c, 200)
	ent := c.Body["entitlements"].(map[string]any)
	if c.str("plan") != "premium" || c.str("complimentary", "plan") != "premium" || c.Body["complimentary"].(map[string]any)["active"] != true ||
		c.str("complimentary", "note") != "Beta customer" || collab(c)["enabled"] != true ||
		c.str("subscription", "plan") != "free" || ent["max_mailboxes"] != 0.0 || ent["max_members"] != 0.0 || ent["monthly_ai_usd"] != 15.0 {
		t.Fatalf("complimentary premium: %s", c.Raw)
	}
	if until, err := time.Parse(time.RFC3339, c.str("complimentary", "until")); err != nil || !until.Equal(future) {
		t.Fatalf("until %q, want %s", c.str("complimentary", "until"), future)
	}
	if !listed("complimentary") || listed("free") || listed("paid") {
		t.Fatal("complimentary workspace listed under the wrong filter")
	}
	row := viewer.do("GET", "/v1/admin/workspaces?q="+url.QueryEscape(owner.email), nil)
	if !strings.Contains(string(row.Raw), `"plan":"premium"`) {
		t.Fatalf("row plan: %s", row.Raw)
	}

	// Complimentary Pro: Pro's allowance, still with Collab.
	p := support.do("PUT", path, map[string]any{"plan": "pro"})
	want(t, "pro", p, 200)
	if p.str("plan") != "pro" || collab(p)["enabled"] != true || p.Body["entitlements"].(map[string]any)["monthly_ai_usd"] != 10.0 ||
		p.Body["complimentary"].(map[string]any)["until"] != nil {
		t.Fatalf("complimentary pro: %s", p.Raw)
	}

	// Ending it returns the workspace to free.
	n := support.do("PUT", path, map[string]any{"plan": "none"})
	want(t, "end", n, 200)
	if n.str("plan") != "free" || n.Body["complimentary"] != nil || collab(n)["enabled"] != false || listed("complimentary") {
		t.Fatalf("ended: %s", n.Raw)
	}

	// Audited in both logs (the note only in the admin's), and the app hears billing.updated.
	audit := owner.app.do("GET", "/v1/audit-logs?limit=100", nil)
	if !strings.Contains(string(audit.Raw), `"workspace.complimentary_changed"`) || !strings.Contains(string(audit.Raw), `"instance_admin"`) ||
		strings.Contains(string(audit.Raw), "Beta customer") {
		t.Fatalf("workspace audit: %s", audit.Raw)
	}
	aa := viewer.do("GET", "/v1/admin/audit?action=workspace.complimentary_changed&target_id="+wid, nil)
	want(t, "admin audit", aa, 200)
	if strings.Count(string(aa.Raw), `"workspace.complimentary_changed"`) != 3 || !strings.Contains(string(aa.Raw), "Beta customer") {
		t.Fatalf("admin audit: %s", aa.Raw)
	}
	var events int
	if err := e.d.DB.Pool.QueryRow(context.Background(), `SELECT count(*) FROM events WHERE workspace_id = $1 AND type = 'billing.updated'`, wid).
		Scan(&events); err != nil || events != 3 {
		t.Fatalf("billing.updated events: %d %v", events, err)
	}
}
