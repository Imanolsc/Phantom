-- Phantom · 12/12/2026 · YA APLICADO en el proyecto pyekewhfoqvvwmlnuswx. No hace falta volver a ejecutarlo.
-- Se guarda aquí para que el repositorio refleje cómo está la base de datos.
-- 1) Tabla workspace_backups: copia automática de la versión anterior en cada cambio
--    (150 últimas + la última de cada día durante un año; las copias manuales no se borran).
-- 2) save_workspace(p_document, p_expected_updated_at, p_allow_shrink):
--    - bloquea guardados que borren más de 1 entrenamiento a la vez o vacíen ejercicios/rutinas
--    - detecta conflictos entre dispositivos (si la versión cambió desde que se cargó)
-- 3) restore_workspace_backup(id) y list_workspace_backups()
-- 4) Permite el mismo ejercicio varias veces en una rutina o en un entreno.

create table if not exists public.workspace_backups (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  document jsonb not null,
  reason text not null default 'auto',
  workouts_count integer,
  created_at timestamptz not null default now()
);
create index if not exists workspace_backups_user_idx on public.workspace_backups(user_id, id desc);
alter table public.workspace_backups enable row level security;
drop policy if exists "read own backups" on public.workspace_backups;
create policy "read own backups" on public.workspace_backups for select using (auth.uid() = user_id);

create or replace function public.backup_workspace_before_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.document is distinct from new.document then
    insert into public.workspace_backups(user_id, document, reason, workouts_count)
    values (old.user_id, old.document, 'auto', jsonb_array_length(coalesce(old.document->'workouts','[]'::jsonb)));
    delete from public.workspace_backups b
    where b.user_id = old.user_id and b.reason = 'auto'
      and b.id not in (select id from public.workspace_backups where user_id = old.user_id and reason='auto' order by id desc limit 150)
      and b.id not in (select distinct on (created_at::date) id from public.workspace_backups where user_id = old.user_id and reason='auto' and created_at > now() - interval '365 days' order by created_at::date, id desc);
  end if;
  return new;
end;
$$;
drop trigger if exists backup_workspace_before_update on public.user_workspaces;
create trigger backup_workspace_before_update before update on public.user_workspaces
for each row execute procedure public.backup_workspace_before_update();

alter table public.performed_sets add column if not exists exercise_position integer not null default 0;
alter table public.routine_exercises add column if not exists position integer not null default 0;
-- (En la base real se renumeraron las filas existentes antes de cambiar las claves primarias.)
alter table public.performed_sets drop constraint if exists performed_sets_pkey;
alter table public.performed_sets add primary key (user_id, workout_id, exercise_position, set_number);
alter table public.routine_exercises drop constraint if exists routine_exercises_pkey;
alter table public.routine_exercises add primary key (user_id, routine_id, position);

drop function if exists public.save_workspace(jsonb);
create or replace function public.save_workspace(p_document jsonb, p_expected_updated_at timestamptz default null, p_allow_shrink boolean default false)
returns timestamptz language plpgsql security invoker set search_path = public as $$
declare
  owner_id uuid := auth.uid();
  old_doc jsonb; old_updated timestamptz; new_updated timestamptz;
  n_old int; n_new int;
begin
  if owner_id is null then raise exception 'Authentication required'; end if;
  if jsonb_typeof(p_document -> 'categories') <> 'array' or jsonb_typeof(p_document -> 'exercises') <> 'array'
     or jsonb_typeof(p_document -> 'routines') <> 'array' or jsonb_typeof(p_document -> 'workouts') <> 'array' then
    raise exception 'Workspace data is invalid';
  end if;
  select document, updated_at into old_doc, old_updated from public.user_workspaces where user_id = owner_id for update;
  if old_doc is not null then
    if p_expected_updated_at is not null and old_updated <> p_expected_updated_at then
      raise exception 'CONFLICT: los datos cambiaron en otro dispositivo';
    end if;
    if not p_allow_shrink then
      n_old := jsonb_array_length(coalesce(old_doc->'workouts','[]'::jsonb));
      n_new := jsonb_array_length(p_document->'workouts');
      if n_new < n_old - 1 then raise exception 'SAFETY: guardado bloqueado, borraría % entrenamientos', n_old - n_new; end if;
      if jsonb_array_length(coalesce(old_doc->'exercises','[]'::jsonb)) > 0 and jsonb_array_length(p_document->'exercises') = 0 then
        raise exception 'SAFETY: guardado bloqueado, borraría todos los ejercicios'; end if;
      if jsonb_array_length(coalesce(old_doc->'routines','[]'::jsonb)) > 0 and jsonb_array_length(p_document->'routines') = 0 then
        raise exception 'SAFETY: guardado bloqueado, borraría todas las rutinas'; end if;
    end if;
  end if;

  insert into public.user_workspaces(user_id, document, updated_at) values (owner_id, p_document, now())
  on conflict (user_id) do update set document = excluded.document, updated_at = now()
  returning updated_at into new_updated;

  delete from public.performed_sets where user_id = owner_id;
  delete from public.workouts where user_id = owner_id;
  delete from public.routine_exercises where user_id = owner_id;
  delete from public.routines where user_id = owner_id;
  delete from public.exercises where user_id = owner_id;
  delete from public.exercise_categories where user_id = owner_id;

  insert into public.exercise_categories(user_id, id, name)
  select owner_id, (x ->> 'id')::uuid, x ->> 'name' from jsonb_array_elements(p_document -> 'categories') x;
  insert into public.exercises(user_id, id, category_id, name)
  select owner_id, (x ->> 'id')::uuid, (x ->> 'categoryId')::uuid, x ->> 'name' from jsonb_array_elements(p_document -> 'exercises') x
  where (x ->> 'categoryId') is not null and exists (select 1 from jsonb_array_elements(p_document -> 'categories') c where c ->> 'id' = x ->> 'categoryId');
  insert into public.routines(user_id, id, name)
  select owner_id, (x ->> 'id')::uuid, x ->> 'name' from jsonb_array_elements(p_document -> 'routines') x;
  insert into public.routine_exercises(user_id, routine_id, position, exercise_id, target_sets, target_reps)
  select owner_id, (r ->> 'id')::uuid, i.ord::integer, (i.value ->> 'exerciseId')::uuid,
         least(greatest(coalesce((i.value ->> 'sets')::integer,1),1),30), least(greatest(coalesce((i.value ->> 'reps')::integer,1),1),100)
  from jsonb_array_elements(p_document -> 'routines') r
  cross join lateral jsonb_array_elements(coalesce(r -> 'items','[]'::jsonb)) with ordinality i(value, ord)
  where exists (select 1 from public.exercises e where e.user_id = owner_id and e.id = (i.value ->> 'exerciseId')::uuid);
  insert into public.workouts(user_id, id, workout_date, routine_name)
  select owner_id, (w ->> 'id')::uuid, (w ->> 'date')::date, coalesce(nullif(w ->> 'routineName',''), 'Entreno libre')
  from jsonb_array_elements(p_document -> 'workouts') w;
  insert into public.performed_sets(user_id, workout_id, exercise_position, exercise_id, exercise_name, set_number, reps, weight)
  select owner_id, (w ->> 'id')::uuid, e.ord::integer, (e.value ->> 'exerciseId')::uuid, coalesce(e.value ->> 'name',''), s.ord::integer,
         (s.value ->> 'reps')::integer, (s.value ->> 'weight')::numeric
  from jsonb_array_elements(p_document -> 'workouts') w
  cross join lateral jsonb_array_elements(coalesce(w -> 'exercises','[]'::jsonb)) with ordinality e(value, ord)
  cross join lateral jsonb_array_elements(coalesce(e.value -> 'sets','[]'::jsonb)) with ordinality s(value, ord)
  where (s.value ->> 'reps') ~ '^\d+$' and (s.value ->> 'reps')::integer > 0 and (s.value ->> 'weight') ~ '^\d+(\.\d+)?$';
  return new_updated;
end;
$$;

create or replace function public.restore_workspace_backup(p_backup_id bigint)
returns timestamptz language plpgsql security invoker set search_path = public as $$
declare doc jsonb;
begin
  select document into doc from public.workspace_backups where id = p_backup_id and user_id = auth.uid();
  if doc is null then raise exception 'Copia no encontrada'; end if;
  return public.save_workspace(doc, null, true);
end;
$$;

create or replace function public.list_workspace_backups()
returns table(id bigint, reason text, workouts_count integer, created_at timestamptz)
language sql security invoker set search_path = public as $$
  select id, reason, workouts_count, created_at from public.workspace_backups where user_id = auth.uid() order by id desc limit 60;
$$;

-- Las funciones de trigger no deben poder llamarse por la API
revoke execute on function public.backup_workspace_before_update() from public, anon, authenticated;
revoke execute on function public.create_profile_for_new_user() from public, anon, authenticated;
