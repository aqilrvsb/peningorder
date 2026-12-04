-- Problem-parcel alert (2026-12-04): newly problematic Shipped orders blink in Pending Tracking and
-- a count badge shows on the sidebar until that person opens the tab.
-- Spec: docs/superpowers/specs/2026-12-04-problem-parcel-alert-design.md

-- When the courier status last changed to a problem text (any writer: webhooks, J&T sync, manual sync).
alter table public.customer_purchases add column if not exists problem_at timestamptz;
-- When this user last opened Pending Tracking.
alter table public.profiles add column if not exists problem_seen_at timestamptz;

create index if not exists customer_purchases_problem_at_idx
  on public.customer_purchases (problem_at) where problem_at is not null;

-- Same word list as PROBLEM_RE in LogisticPendingTracking.tsx / LogisticSummary.tsx / AccountSalary.tsx.
-- A changed status that is a problem → stamp now; a changed status that is NOT a problem (e.g. back to
-- "On Delivery") → clear, so only parcels that are problematic right now count as new.
create or replace function public.stamp_problem_at() returns trigger
language plpgsql as $$
begin
  if new.seos is distinct from old.seos then
    if coalesce(new.seos, '') ~* 'problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return' then
      new.problem_at := now();
    else
      new.problem_at := null;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_stamp_problem_at on public.customer_purchases;
create trigger trg_stamp_problem_at
  before update of seos on public.customer_purchases
  for each row execute function public.stamp_problem_at();

-- Marks "I opened Pending Tracking now" for the caller and returns the PREVIOUS value, so the page
-- knows which problems are new for this visit.
create or replace function public.mark_problems_seen() returns timestamptz
language sql security definer set search_path = public as $$
  with prev as (select problem_seen_at from public.profiles where id = auth.uid()),
       upd as (update public.profiles set problem_seen_at = now() where id = auth.uid() returning 1)
  select (select problem_seen_at from prev);
$$;
revoke all on function public.mark_problems_seen() from public, anon;
grant execute on function public.mark_problems_seen() to authenticated;

-- Launch: the parcels that are problematic right now blink once for everyone.
update public.customer_purchases set problem_at = now()
where delivery_status = 'Shipped'
  and coalesce(seos, '') ~* 'problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return';
