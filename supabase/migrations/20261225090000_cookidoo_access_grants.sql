-- Cookidoo connector is off by default; an admin enables it per account.
--
-- A row means "this account may use the Cookidoo connector". Backend-only:
-- RLS without policies and no Data API grants. The foreign key cascades, so
-- private.delete_user_account needs no change (it deletes from auth.users).
--
-- Existing cookidoo_credentials rows are left untouched: without a grant the
-- server neither reads nor uses them, and their owners can still delete them.
--
-- Production migrations run ONLY via the "Apply Supabase Migrations" workflow.

CREATE TABLE public.cookidoo_access_grants (
  user_id    uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cookidoo_access_grants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.cookidoo_access_grants FROM PUBLIC, anon, authenticated;
