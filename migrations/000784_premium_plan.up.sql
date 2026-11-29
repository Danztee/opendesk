-- Plans (contracts/billing.md "Plans"): Collab is on Pro and Premium, and the collab plan is
-- Premium. An instance admin's complimentary plan replaces Collab access
-- (contracts/admin.md "Complimentary plan"); complimentary Collab becomes complimentary Premium.
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_plan_check;
UPDATE subscriptions SET plan = 'premium' WHERE plan = 'collab';
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_plan_check CHECK (plan IN ('free', 'pro', 'premium'));

ALTER TABLE subscriptions
    ADD COLUMN complimentary_plan text CHECK (complimentary_plan IN ('pro', 'premium')),
    ADD COLUMN complimentary_until timestamptz,
    ADD COLUMN complimentary_note text NOT NULL DEFAULT '';

UPDATE subscriptions
SET complimentary_plan = 'premium', complimentary_until = collab_until, complimentary_note = collab_note
WHERE collab_access = 'complimentary';
