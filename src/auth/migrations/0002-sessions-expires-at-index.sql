-- Speed up Sessions.deleteExpired as auth_private.sessions grows.
create index sessions_expires_at on auth_private.sessions (expires_at);
