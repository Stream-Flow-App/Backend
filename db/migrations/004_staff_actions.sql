-- What the staff did, to whom, and why. The name is kept as it was, because the song or album may be gone later.
CREATE TABLE staff_actions (
  id          text PRIMARY KEY DEFAULT new_id(),
  staff_id    text REFERENCES users ON DELETE SET NULL,
  action      text NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('user', 'song', 'album', 'playlist', 'application')),
  target_id   text NOT NULL,
  target_name text NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_actions_newest ON staff_actions (created_at DESC, id DESC);
CREATE INDEX staff_actions_by_staff ON staff_actions (staff_id);
ALTER TABLE staff_actions ENABLE ROW LEVEL SECURITY;

-- Moderators cannot lift what an admin decided. Nobody wrote down who made the older suspensions, so those are for admins.
ALTER TABLE users ADD COLUMN suspended_by_admin boolean NOT NULL DEFAULT false;
UPDATE users SET suspended_by_admin = true WHERE NOT is_active OR banned_until > now();

-- The few closed accounts, whose songs and lists are hidden.
CREATE INDEX users_closed ON users (id) WHERE NOT is_active;
