-- Supports revocation of all sessions of a user and cascading user deletion.
CREATE INDEX sessions_user_id ON sessions(user_id);
