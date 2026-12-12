-- An instance admin's complimentary plan (subscriptions.complimentary_*, migration 000784)
-- replaced Collab access.
ALTER TABLE subscriptions
    DROP COLUMN IF EXISTS collab_access,
    DROP COLUMN IF EXISTS collab_until,
    DROP COLUMN IF EXISTS collab_note;
