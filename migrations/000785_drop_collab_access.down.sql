ALTER TABLE subscriptions
    ADD COLUMN IF NOT EXISTS collab_access text NOT NULL DEFAULT 'offered' CHECK (collab_access IN ('none', 'offered', 'complimentary')),
    ADD COLUMN IF NOT EXISTS collab_until timestamptz,
    ADD COLUMN IF NOT EXISTS collab_note text NOT NULL DEFAULT '';

UPDATE subscriptions
SET collab_access = 'complimentary', collab_until = complimentary_until, collab_note = complimentary_note
WHERE complimentary_plan = 'premium';
