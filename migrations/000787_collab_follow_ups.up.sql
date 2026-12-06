-- Follow-ups (contracts/collab.md "Follow-ups"): a member's own follow-up texts, and the
-- follow-ups their sends scheduled. A follow-up replies in the conversation when nobody has
-- written in it since the message it follows; any later message stops it.
CREATE TABLE collab_follow_up_prefs (
    workspace_id       uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    first_html         text NOT NULL DEFAULT '',
    -- The second follow-up goes second_after_hours after the first, when it is not empty.
    second_html        text NOT NULL DEFAULT '',
    second_after_hours integer NOT NULL DEFAULT 72 CHECK (second_after_hours BETWEEN 1 AND 720),
    -- A follow-up due on a Saturday or Sunday goes on Monday at the same time.
    skip_weekends      boolean NOT NULL DEFAULT true,
    updated_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);

-- One row per follow-up step. The texts are copied when the email is sent, so editing the
-- settings later changes no scheduled follow-up. Sending the first step schedules the
-- second (next_html) as a new row that follows the first's sent message.
CREATE TABLE collab_follow_ups (
    id               uuid PRIMARY KEY,
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    account_id       uuid NOT NULL REFERENCES collab_accounts(id) ON DELETE CASCADE,
    thread_id        uuid NOT NULL REFERENCES collab_threads(id) ON DELETE CASCADE,
    -- The sent message it follows; deleting that message drops its follow-up.
    after_message_id uuid NOT NULL REFERENCES collab_messages(id) ON DELETE CASCADE,
    -- The member it goes out for. Kept when they leave, so it fails with a reason.
    user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step             smallint NOT NULL DEFAULT 1 CHECK (step BETWEEN 1 AND 2),
    body_html        text NOT NULL,
    next_html        text NOT NULL DEFAULT '',
    next_after_hours integer NOT NULL DEFAULT 0,
    skip_weekends    boolean NOT NULL DEFAULT false,
    time_zone        text NOT NULL DEFAULT 'UTC',
    due_at           timestamptz NOT NULL,
    status           text NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'sending', 'sent', 'replied', 'stopped', 'cancelled', 'failed')),
    reason           text NOT NULL DEFAULT '',
    sent_message_id  uuid,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    ended_at         timestamptz
);
CREATE INDEX collab_follow_ups_due_idx ON collab_follow_ups(due_at) WHERE status = 'scheduled';
CREATE INDEX collab_follow_ups_thread_idx ON collab_follow_ups(thread_id) WHERE status IN ('scheduled', 'sending');
CREATE INDEX collab_follow_ups_user_idx ON collab_follow_ups(workspace_id, user_id, created_at DESC);
