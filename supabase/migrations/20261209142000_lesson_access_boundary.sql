alter table public.lessons
  add column if not exists is_published boolean not null default false;

update public.lessons
set is_published = true;

create index if not exists lessons_published_module_idx
  on public.lessons (module_id, position)
  where is_published;

drop policy if exists "course members read lessons" on public.lessons;
drop policy if exists "public can read published lessons" on public.lessons;

create or replace view public.published_course_syllabus
with (security_invoker = false)
as
select
  l.id as lesson_id,
  l.module_id,
  m.course_id,
  l.title as lesson_title,
  l.duration as lesson_duration,
  l.position as lesson_position,
  l.is_preview
from public.lessons l
join public.modules m on m.id = l.module_id
join public.courses c on c.id = m.course_id
where c.status = 'published'
  and l.is_published;

grant select on public.published_course_syllabus to anon, authenticated;
