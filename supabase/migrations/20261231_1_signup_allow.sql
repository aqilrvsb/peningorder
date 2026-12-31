-- No trial, no self-registration (owner 31/12/2026), part 1 of 2.
-- `signup_allow` is how our own server functions (sales-checkout, admin-users, team-staff)
-- announce "I am about to create this account". Part 2 makes handle_new_user() refuse every
-- new auth user that was not announced here. Service role only: RLS on, no policies.
create table if not exists public.signup_allow (
  email text primary key,
  created_at timestamptz not null default now()
);
alter table public.signup_allow enable row level security;
revoke all on public.signup_allow from anon, authenticated;
