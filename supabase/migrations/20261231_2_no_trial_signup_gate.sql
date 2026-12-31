-- No trial, no self-registration (owner 31/12/2026), part 2 of 2.
-- Apply only after sales-checkout, admin-users and team-staff are deployed with allowSignup().
--
-- Before: ANY insert into auth.users (the public Supabase sign-up endpoint included) got a
-- client profile on plan 'trial' with 14 free days, and its metadata was trusted, so a
-- stranger could also register as a tenant's staff (staff_of).
-- Now:   a new auth user is refused unless its email was written to signup_allow in the last
--        15 minutes by one of our server functions; a new client starts 'unpaid' and already
--        expired (the plan and its days come only from a payment or from the admin).

alter table public.profiles alter column plan set default 'unpaid';

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_full_name text := coalesce(NEW.raw_user_meta_data->>'full_name', '');
  v_staff_of text := NEW.raw_user_meta_data->>'staff_of';
  v_staff_idstaff text := NEW.raw_user_meta_data->>'staff_idstaff';
  v_staff_role text := coalesce(NEW.raw_user_meta_data->>'staff_role', 'marketer');
  v_idstaff text;
  v_attempt int := 0;
  v_constraint text;
  v_parent uuid;
  v_expiry timestamptz;
  v_allowed boolean;
begin
  -- Gate: only accounts announced by our own server functions may exist.
  delete from public.signup_allow where created_at < now() - interval '15 minutes';
  with used as (
    delete from public.signup_allow where email = lower(coalesce(NEW.email, '')) returning 1
  )
  select exists (select 1 from used) into v_allowed;
  if not v_allowed then
    raise exception 'signup_not_allowed: accounts are created through PeningOrder checkout only';
  end if;

  if v_staff_of is not null and v_staff_idstaff is not null then
    v_parent := v_staff_of::uuid;
    select plan_expires_at into v_expiry from public.profiles where id = v_parent;
    insert into public.profiles (id, email, username, full_name, business_name, whatsapp, whatsapp_number, idstaff, is_active, plan, plan_expires_at, parent_user_id)
    values (
      NEW.id, NEW.email,
      coalesce(NEW.raw_user_meta_data->>'username', v_staff_idstaff),
      v_full_name, '',
      coalesce(NEW.raw_user_meta_data->>'whatsapp', ''),
      coalesce(NEW.raw_user_meta_data->>'whatsapp', ''),
      v_staff_idstaff, true, 'staff', v_expiry, v_parent
    );
    insert into public.user_roles (user_id, role)
    values (NEW.id, (case when v_staff_role in ('logistic', 'hr') then v_staff_role else 'marketer' end)::app_role);
    return NEW;
  end if;

  loop
    v_attempt := v_attempt + 1;
    v_idstaff := public.gen_idstaff(v_full_name);
    begin
      insert into public.profiles (id, email, username, full_name, business_name, whatsapp, idstaff, is_active, plan, plan_expires_at)
      values (
        NEW.id, NEW.email,
        coalesce(NEW.raw_user_meta_data->>'username', split_part(NEW.email, '@', 1)),
        v_full_name,
        coalesce(NEW.raw_user_meta_data->>'business_name', ''),
        coalesce(NEW.raw_user_meta_data->>'whatsapp', ''),
        v_idstaff, true,
        'unpaid', now()   -- no trial, no free days
      );
      exit;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'profiles_idstaff_key' and v_attempt < 10 then
        -- idstaff collision: try another one
      else
        raise;
      end if;
    end;
  end loop;

  insert into public.user_roles (user_id, role) values (NEW.id, 'client');
  return NEW;
end;
$function$;
