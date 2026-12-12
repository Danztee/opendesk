package plan

import (
	"testing"
	"time"
)

// TestOverrides: an override replaces the plan's limit, 0 lifts it, nil keeps it.
func TestOverrides(t *testing.T) {
	five, zero, ai := 5, 0, Micro(25_000_000)
	e := Entitlements{Plan: Free, MaxMailboxes: FreeMaxMailboxes, MaxMembers: FreeMaxMembers, MonthlyUSD: FreeMonthlyUSD}
	Overrides{MaxMailboxes: &five, MaxMembers: &zero, MonthlyUSD: &ai}.apply(&e)
	if e.MaxMailboxes != 5 || e.MaxMembers != 0 || e.MonthlyUSD != ai {
		t.Fatalf("applied: %+v", e)
	}
	e = Entitlements{Plan: Pro, MonthlyUSD: ProUSDPerSeat}
	Overrides{}.apply(&e)
	if e.MaxMailboxes != 0 || e.MonthlyUSD != ProUSDPerSeat {
		t.Fatalf("no overrides: %+v", e)
	}
	var unlimited, more int64 = 0, 500 << 30
	e = Entitlements{Plan: Premium, CollabStorageBytes: PremiumCollabStorageBytesPerSeat}
	Overrides{CollabStorageBytes: &more}.apply(&e)
	if e.CollabStorageBytes != more {
		t.Fatalf("collab storage raised: %+v", e)
	}
	Overrides{CollabStorageBytes: &unlimited}.apply(&e)
	if e.CollabStorageBytes != 0 {
		t.Fatalf("collab storage lifted: %+v", e)
	}
}

// TestPlanLimits: each plan's limits grow with its seats, Collab is on the paid plans
// alone, and self-hosted has no limits.
func TestPlanLimits(t *testing.T) {
	for _, c := range []struct {
		plan             string
		ai               Micro
		imports, storage int64
		mailboxes        int
		collab           bool
	}{
		{Free, FreeMonthlyUSD, FreeImportBytes, 0, FreeMaxMailboxes, false},
		{Pro, 3 * ProUSDPerSeat, 3 * ProImportBytesPerSeat, 3 * ProCollabStorageBytesPerSeat, 0, true},
		{Premium, 3 * PremiumUSDPerSeat, 3 * PremiumImportBytesPerSeat, 3 * PremiumCollabStorageBytesPerSeat, 0, true},
	} {
		e := Entitlements{Plan: c.plan}
		e.limits(3)
		if e.MonthlyUSD != c.ai || e.ImportBytes != c.imports || e.CollabStorageBytes != c.storage ||
			e.MaxMailboxes != c.mailboxes || e.Collab != c.collab {
			t.Fatalf("%s: %+v", c.plan, e)
		}
	}
	var none *Service
	self, err := none.Entitlements(t.Context(), nil, [16]byte{})
	if err != nil || !self.Collab || self.ImportFilesPerMessage != 0 || self.ImportMessageBytes != 0 || self.ImportBytes != 0 {
		t.Fatalf("self-hosted: %+v %v", self, err)
	}
}

// TestComplimentaryActive: a complimentary paid plan is in effect until it ends.
func TestComplimentaryActive(t *testing.T) {
	now := time.Now()
	past, future := now.Add(-time.Minute), now.Add(time.Hour)
	for _, c := range []struct {
		c    Complimentary
		want bool
	}{
		{Complimentary{Plan: Premium}, true},
		{Complimentary{Plan: Pro, Until: &future}, true},
		{Complimentary{Plan: Premium, Until: &past}, false},
		{Complimentary{Plan: Free}, false},
	} {
		if got := c.c.Active(now); got != c.want {
			t.Fatalf("%+v: %v", c.c, got)
		}
	}
	if rank(Premium) <= rank(Pro) || rank(Pro) <= rank(Free) {
		t.Fatal("plans out of order")
	}
}
