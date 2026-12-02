-- Hidden projects (Admin → Projects). A project listed here is left out everywhere: every dashboard tab and both
-- automatic emails, its past numbers included. Delete its row to show it again.
-- Run once in Supabase -> SQL Editor, after schema.sql. Safe to run again.

create table if not exists public.hidden_projects (
  project    text primary key check (project <> '' and project <> 'All'),
  hidden_by  text default public.my_email(),
  hidden_at  timestamptz not null default now()
);

alter table public.hidden_projects enable row level security;

-- every signed-in person's data is trimmed with this list, so everyone may read it; only admins change it
drop policy if exists hidden_read  on public.hidden_projects;
drop policy if exists hidden_write on public.hidden_projects;
create policy hidden_read  on public.hidden_projects for select to authenticated using (true);
create policy hidden_write on public.hidden_projects for all    to authenticated using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.hidden_projects to authenticated;
grant select on public.hidden_projects to service_role;   -- the automatic emails read it with the server key
revoke all on public.hidden_projects from anon;

-- every hide / show goes into the change log with who did it
drop trigger if exists hidden_projects_log on public.hidden_projects;
create trigger hidden_projects_log after insert or update or delete on public.hidden_projects for each row execute function public.log_change();
