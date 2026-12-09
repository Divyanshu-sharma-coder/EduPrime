drop policy if exists "course members read tests" on public.tests;
create policy "enrolled users and course staff read tests"
on public.tests for select to authenticated
using (
  exists (
    select 1
    from public.courses c
    where c.id = course_id
      and (
        public.is_admin()
        or c.teacher_id = (select auth.uid())
        or (
          c.status = 'published'
          and exists (
            select 1
            from public.enrollments e
            where e.course_id = c.id
              and e.user_id = (select auth.uid())
              and e.status = 'active'
              and (e.expires_at is null or e.expires_at > now())
          )
        )
      )
  )
);

drop policy if exists "test members read questions" on public.questions;
create policy "enrolled users and course staff read questions"
on public.questions for select to authenticated
using (
  exists (
    select 1
    from public.tests t
    join public.courses c on c.id = t.course_id
    where t.id = test_id
      and (
        public.is_admin()
        or c.teacher_id = (select auth.uid())
        or (
          c.status = 'published'
          and exists (
            select 1
            from public.enrollments e
            where e.course_id = c.id
              and e.user_id = (select auth.uid())
              and e.status = 'active'
              and (e.expires_at is null or e.expires_at > now())
          )
        )
      )
  )
);

drop policy if exists "users manage their attempts" on public.attempts;
drop policy if exists "teachers read attempts" on public.attempts;
create policy "users and admins read attempts"
on public.attempts for select to authenticated
using (user_id = (select auth.uid()) or public.is_admin());
create policy "course teachers read attempts"
on public.attempts for select to authenticated
using (
  exists (
    select 1
    from public.tests t
    join public.courses c on c.id = t.course_id
    where t.id = test_id and c.teacher_id = (select auth.uid())
  )
);

drop policy if exists "attempt owners manage answers" on public.answers;
drop policy if exists "teachers read answers" on public.answers;
create policy "attempt participants read answer responses"
on public.answers for select to authenticated
using (
  exists (
    select 1
    from public.attempts a
    join public.tests t on t.id = a.test_id
    join public.courses c on c.id = t.course_id
    where a.id = attempt_id
      and (
        a.user_id = (select auth.uid())
        or public.is_admin()
        or c.teacher_id = (select auth.uid())
      )
  )
);

revoke select on public.questions from public, anon, authenticated;
grant select (id, test_id, type, body, options, marks, created_at)
on public.questions to authenticated;

revoke insert, update, delete on public.attempts from public, anon, authenticated;
grant select on public.attempts to authenticated;
revoke insert, update, delete on public.answers from public, anon, authenticated;
grant select on public.answers to authenticated;

create or replace function public.get_teacher_assessment_questions(p_test_id uuid)
returns table (
  id uuid,
  test_id uuid,
  type public.question_type,
  body text,
  options jsonb,
  answer jsonb,
  explanation text,
  marks numeric
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  if not exists (
    select 1
    from public.tests t
    join public.courses c on c.id = t.course_id
    where t.id = p_test_id
      and (c.teacher_id = (select auth.uid()) or public.is_admin())
  ) then
    raise exception 'Assessment access denied.' using errcode = '42501';
  end if;

  return query
  select q.id, q.test_id, q.type, q.body, q.options, q.answer, q.explanation, q.marks
  from public.questions q
  where q.test_id = p_test_id
  order by q.created_at, q.id;
end;
$$;

revoke all on function public.get_teacher_assessment_questions(uuid) from public, anon;
grant execute on function public.get_teacher_assessment_questions(uuid) to authenticated;

create or replace function public.submit_assessment_attempt(p_test_id uuid, p_answers jsonb)
returns table (attempt_id uuid, score numeric)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_negative_marking numeric;
  v_question_count integer;
  v_attempt_id uuid := gen_random_uuid();
  v_score numeric := 0;
  v_item jsonb;
  v_question_id uuid;
  v_response jsonb;
  v_correct_answer jsonb;
  v_marks numeric;
  v_time_spent integer;
  v_seen_questions uuid[] := array[]::uuid[];
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  if p_answers is null or jsonb_typeof(p_answers) <> 'array' or octet_length(p_answers::text) > 1048576 then
    raise exception 'Invalid assessment responses.' using errcode = '22023';
  end if;

  select t.negative_marking
  into v_negative_marking
  from public.tests t
  join public.courses c on c.id = t.course_id
  where t.id = p_test_id
    and (
      public.is_admin()
      or c.teacher_id = v_user_id
      or (
        c.status = 'published'
        and exists (
          select 1
          from public.enrollments e
          where e.course_id = c.id
            and e.user_id = v_user_id
            and e.status = 'active'
            and (e.expires_at is null or e.expires_at > now())
        )
      )
    );

  if not found then
    raise exception 'Assessment access denied.' using errcode = '42501';
  end if;

  select count(*) into v_question_count
  from public.questions q
  where q.test_id = p_test_id;
  if jsonb_array_length(p_answers) > v_question_count then
    raise exception 'Too many assessment responses.' using errcode = '22023';
  end if;

  insert into public.attempts (id, test_id, user_id)
  values (v_attempt_id, p_test_id, v_user_id);

  for v_item in select value from jsonb_array_elements(p_answers)
  loop
    if jsonb_typeof(v_item) <> 'object' or not (v_item ? 'question_id') or not (v_item ? 'response') then
      raise exception 'Invalid assessment response.' using errcode = '22023';
    end if;

    begin
      v_question_id := (v_item ->> 'question_id')::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid question identifier.' using errcode = '22023';
    end;

    if v_question_id = any(v_seen_questions) then
      raise exception 'Duplicate question response.' using errcode = '22023';
    end if;
    v_seen_questions := array_append(v_seen_questions, v_question_id);

    if v_item ? 'time_spent' then
      if jsonb_typeof(v_item -> 'time_spent') <> 'number'
        or (v_item ->> 'time_spent') !~ '^[0-9]{1,6}$' then
        raise exception 'Invalid response time.' using errcode = '22023';
      end if;
      v_time_spent := (v_item ->> 'time_spent')::integer;
    else
      v_time_spent := 0;
    end if;

    v_response := v_item -> 'response';
    select q.answer, q.marks
    into v_correct_answer, v_marks
    from public.questions q
    where q.id = v_question_id and q.test_id = p_test_id
    for share;

    if not found then
      raise exception 'Question does not belong to this assessment.' using errcode = '22023';
    end if;

    insert into public.answers (attempt_id, question_id, response, time_spent)
    values (v_attempt_id, v_question_id, v_response, v_time_spent);

    if v_correct_answer <> 'null'::jsonb and v_response = v_correct_answer then
      v_score := v_score + v_marks;
    elsif v_response <> 'null'::jsonb then
      v_score := v_score - v_negative_marking;
    end if;
  end loop;

  update public.attempts
  set score = v_score, submitted_at = now()
  where id = v_attempt_id;

  return query select v_attempt_id, v_score;
end;
$$;

revoke all on function public.submit_assessment_attempt(uuid, jsonb) from public, anon;
grant execute on function public.submit_assessment_attempt(uuid, jsonb) to authenticated;
