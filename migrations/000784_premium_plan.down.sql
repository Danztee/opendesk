ALTER TABLE subscriptions
    DROP COLUMN IF EXISTS complimentary_note,
    DROP COLUMN IF EXISTS complimentary_until,
    DROP COLUMN IF EXISTS complimentary_plan;

ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_plan_check;
UPDATE subscriptions SET plan = 'collab' WHERE plan = 'premium';
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_plan_check CHECK (plan IN ('free', 'pro', 'collab'));
