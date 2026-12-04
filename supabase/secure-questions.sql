-- ============================================
-- LOCOMOTIVE — Questions and answers stay on the server, STEP 1 of 2
-- Run this ENTIRE file in the Supabase SQL Editor BEFORE the new code goes
-- live. It only adds things, so the site keeps working as it is. Safe to re-run.
-- Step 2 (secure-questions-lock.sql) closes the questions table once the new
-- code is live.
--
-- Before: the questions table was readable by anyone, signed in or not, with
-- the correct answers and explanations, and the browser marked each test and
-- saved its own score.
-- After both steps:
--   * Only admins read the questions table directly.
--   * Students start a test through start_quiz / start_custom_test, which
--     check access and hand out the questions WITHOUT answers, recording
--     which questions that test got (test_sessions).
--   * submit_test marks that test on the server, saves the score, and only
--     then returns the correct answers and explanations, for those questions.
--   * test_review_questions returns the full questions of a student's own
--     past test, for Previous Tests.
--   * Students can no longer write test results or change their own plan.
--
-- 2026-12-04, after both steps: Create Test leaves out paid courses (any
-- course with a section to buy), for everyone, admins included. Re-run this
-- file to apply it.
-- ============================================

-- ===== 1. The tests the server has handed out =====
CREATE TABLE IF NOT EXISTS public.test_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    -- In the order the student sees them.
    question_ids text[] NOT NULL,
    -- Set for a course quiz.
    lesson_id text REFERENCES public.topics(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    submitted_at timestamptz,
    test_result_id uuid REFERENCES public.test_results(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS test_sessions_user_idx ON public.test_sessions (user_id, created_at);

-- Only the functions below use it: no policies, no direct access.
ALTER TABLE public.test_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.test_sessions FROM anon, authenticated;


-- ===== 2. Helpers (not callable through the API) =====

-- Questions as students get them before submitting: no answer, no explanation.
CREATE OR REPLACE FUNCTION public.questions_without_answers(p_ids text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', q.id, 'subject', q.subject, 'topic', q.topic, 'difficulty', q.difficulty,
        'stem', q.stem, 'options', q.options, 'source', q.source, 'year', q.year,
        'image_url', q.image_url, 'lesson_id', q.lesson_id, 'topic_id', q.topic_id
    ) ORDER BY o.ord), '[]'::jsonb)
    FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
    JOIN public.questions q ON q.id = o.id;
$$;

-- Same rule as lessons (api/lesson-media): a module in no paid section is
-- free; otherwise the student needs active or granted access to a section
-- containing it.
CREATE OR REPLACE FUNCTION public.can_open_module(p_user uuid, p_module text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.section_module_map WHERE module_id = p_module)
        OR EXISTS (
            SELECT 1
            FROM public.section_module_map m
            JOIN public.student_section_access a ON a.section_id = m.section_id
            WHERE m.module_id = p_module
              AND a.user_id = p_user
              AND a.status IN ('active', 'free_grant')
        );
$$;

-- LOCOMOTIVE Original questions in Create Test: admins, and students whose
-- plan isn't the free one (as Create Test already showed it).
CREATE OR REPLACE FUNCTION public.has_premium_questions(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.is_any_admin() OR EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = p_user AND plan IS NOT NULL AND plan <> '' AND plan <> 'free-trial'
    );
$$;

-- Paid courses never show up in Create Test, for now (client, 2026-12-04).
-- A course is paid when it has a section to buy, the same sections that lock
-- its lessons. Questions belong to the course named in their subject.
-- Callable by anyone: whether a course is paid isn't a secret, and the
-- counts view below needs it.
CREATE OR REPLACE FUNCTION public.in_paid_course(p_subject text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.courses c
        JOIN public.course_sections s ON s.course_id = c.id
        WHERE c.name = p_subject
    );
$$;
GRANT EXECUTE ON FUNCTION public.in_paid_course(text) TO anon, authenticated;

-- The correct answers and explanations of a marked test, in its order.
CREATE OR REPLACE FUNCTION public.test_answer_key(p_result_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', q.id, 'correct_answer', q.correct_answer, 'explanation', q.explanation
    ) ORDER BY a.position NULLS LAST, a.id), '[]'::jsonb)
    FROM public.test_answers a
    JOIN public.questions q ON q.id = a.question_id
    WHERE a.test_result_id = p_result_id;
$$;

-- A session's questions marked against the picked options (p_answers[i] is
-- the option picked for the i-th question; null = unanswered). A question
-- deleted since the test started is left out.
CREATE OR REPLACE FUNCTION public.mark_answers(p_ids text[], p_answers int[])
RETURNS TABLE (ord int, question_id text, picked int, is_correct boolean, subject text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT o.ord::int, q.id, p.picked,
           CASE WHEN p.picked IS NULL THEN NULL ELSE p.picked = q.correct_answer END,
           q.subject
    FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
    JOIN public.questions q ON q.id = o.id
    CROSS JOIN LATERAL (
        SELECT CASE WHEN o.ord <= coalesce(array_length(p_answers, 1), 0) THEN p_answers[o.ord] END AS picked
    ) p;
$$;

-- What submit_test returns: the score and the answer key.
CREATE OR REPLACE FUNCTION public.test_outcome(p_result_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT jsonb_build_object(
        'result_id', r.id,
        'correct', r.correct,
        'incorrect', r.incorrect,
        'unanswered', r.unanswered,
        'score', r.score,
        'max_score', r.max_score,
        'key', public.test_answer_key(r.id)
    )
    FROM public.test_results r
    WHERE r.id = p_result_id;
$$;

REVOKE EXECUTE ON FUNCTION public.questions_without_answers(text[]) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.can_open_module(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_premium_questions(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.test_answer_key(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.test_outcome(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mark_answers(text[], int[]) FROM PUBLIC, anon, authenticated;


-- ===== 3. Starting a test =====

-- A course quiz: the questions placed in it, if the student may open it.
-- Returns { session_id, questions } (session_id null when the quiz is empty).
CREATE OR REPLACE FUNCTION public.start_quiz(p_lesson_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_user uuid := auth.uid();
    v_module text;
    v_ids text[];
    v_session uuid;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in to take this quiz.' USING ERRCODE = '28000';
    END IF;
    SELECT module_id INTO v_module FROM public.topics WHERE id = p_lesson_id AND lesson_type = 'quiz';
    IF v_module IS NULL THEN
        RAISE EXCEPTION 'This quiz can’t be found.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT public.is_any_admin() AND NOT public.can_open_module(v_user, v_module) THEN
        RAISE EXCEPTION 'This quiz is in a part of the course you haven’t unlocked yet.' USING ERRCODE = '42501';
    END IF;

    SELECT array_agg(id ORDER BY created_at, id) INTO v_ids
    FROM public.questions WHERE lesson_id = p_lesson_id;
    IF v_ids IS NULL THEN
        RETURN jsonb_build_object('session_id', NULL, 'questions', '[]'::jsonb);
    END IF;

    INSERT INTO public.test_sessions (user_id, question_ids, lesson_id)
    VALUES (v_user, v_ids, p_lesson_id)
    RETURNING id INTO v_session;
    RETURN jsonb_build_object('session_id', v_session, 'questions', public.questions_without_answers(v_ids));
END;
$$;

-- Create Test: a random draw from the chosen courses, topics and untagged
-- course questions (p_all = every question), with the filters, never from a
-- paid course (in_paid_course). LOCOMOTIVE Original questions only for
-- has_premium_questions. Returns
-- { session_id, questions, matched }; matched counts the matches before
-- premium ones are left out, so the page can tell "nothing matched" from
-- "all premium".
CREATE OR REPLACE FUNCTION public.start_custom_test(
    p_all boolean,
    p_courses text[],
    p_topic_ids uuid[],
    p_untagged_courses text[],
    p_difficulty text,
    p_source text,
    p_count int
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_user uuid := auth.uid();
    v_premium boolean;
    v_matched int;
    v_ids text[];
    v_session uuid;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in to create a test.' USING ERRCODE = '28000';
    END IF;
    v_premium := public.has_premium_questions(v_user);

    WITH matching AS (
        SELECT q.id, q.source
        FROM public.questions q
        WHERE (coalesce(p_all, false)
               OR q.subject = ANY (coalesce(p_courses, '{}'))
               OR q.topic_id = ANY (coalesce(p_topic_ids, '{}'))
               OR (q.topic_id IS NULL AND q.subject = ANY (coalesce(p_untagged_courses, '{}'))))
          AND (coalesce(p_difficulty, 'all') = 'all' OR q.difficulty = p_difficulty)
          AND (coalesce(p_source, 'all') = 'all' OR q.source = p_source)
          AND NOT public.in_paid_course(q.subject)
    ),
    drawn AS (
        SELECT id FROM matching
        WHERE v_premium OR source IS DISTINCT FROM 'locomotive-original'
        ORDER BY random()
        LIMIT greatest(1, least(coalesce(p_count, 60), 200))
    )
    SELECT (SELECT count(*) FROM matching), (SELECT array_agg(id) FROM drawn)
    INTO v_matched, v_ids;

    IF v_ids IS NULL THEN
        RETURN jsonb_build_object('session_id', NULL, 'questions', '[]'::jsonb, 'matched', v_matched);
    END IF;

    INSERT INTO public.test_sessions (user_id, question_ids)
    VALUES (v_user, v_ids)
    RETURNING id INTO v_session;
    RETURN jsonb_build_object(
        'session_id', v_session,
        'questions', public.questions_without_answers(v_ids),
        'matched', v_matched
    );
END;
$$;


-- ===== 4. Submitting: marked here, then the answers =====
-- p_answers[i] is the option picked for the i-th question of the session
-- (null = unanswered). A test is marked once; sending it again (e.g. after a
-- dropped connection) returns the same result.
CREATE OR REPLACE FUNCTION public.submit_test(
    p_session_id uuid,
    p_answers int[],
    p_name text,
    p_duration text,
    p_mode text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_user uuid := auth.uid();
    s public.test_sessions%ROWTYPE;
    v_result uuid;
    v_total int;
    v_correct int;
    v_incorrect int;
    v_unanswered int;
    v_subjects text[];
    v_name text;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in to submit this test.' USING ERRCODE = '28000';
    END IF;
    SELECT * INTO s FROM public.test_sessions
    WHERE id = p_session_id AND user_id = v_user
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This test can’t be found. Start it again.' USING ERRCODE = 'P0002';
    END IF;
    IF s.submitted_at IS NOT NULL AND s.test_result_id IS NOT NULL THEN
        RETURN public.test_outcome(s.test_result_id);
    END IF;

    -- Mark each question the session handed out.
    SELECT count(*),
           count(*) FILTER (WHERE is_correct),
           count(*) FILTER (WHERE is_correct = false),
           count(*) FILTER (WHERE is_correct IS NULL),
           coalesce(array_agg(DISTINCT subject) FILTER (WHERE subject IS NOT NULL), '{}')
    INTO v_total, v_correct, v_incorrect, v_unanswered, v_subjects
    FROM public.mark_answers(s.question_ids, p_answers);

    v_name := left(nullif(btrim(coalesce(p_name, '')), ''), 120);
    INSERT INTO public.test_results (
        user_id, name, duration, mode, total_questions, correct, incorrect, unanswered,
        score, max_score, subjects, source
    ) VALUES (
        v_user, coalesce(v_name, 'Practice Test'), left(p_duration, 40),
        CASE WHEN p_mode = 'untimed' THEN 'untimed' ELSE 'timed' END,
        v_total, v_correct, v_incorrect, v_unanswered,
        v_correct * 1.5 - v_incorrect * 0.4, v_total * 1.5, v_subjects, 'mixed'
    )
    RETURNING id INTO v_result;

    INSERT INTO public.test_answers (test_result_id, question_id, selected_answer, is_correct, position)
    SELECT v_result, m.question_id, m.picked, m.is_correct, m.ord - 1
    FROM public.mark_answers(s.question_ids, p_answers) m;

    UPDATE public.test_sessions
    SET submitted_at = now(), test_result_id = v_result
    WHERE id = s.id;

    RETURN public.test_outcome(v_result);
END;
$$;


-- ===== 5. Reviewing a past test =====
-- The full questions (answers and explanations included) of one of the
-- caller's own marked tests, in the order they were taken.
CREATE OR REPLACE FUNCTION public.test_review_questions(p_result_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY a.position NULLS LAST, a.id), '[]'::jsonb)
    FROM public.test_results r
    JOIN public.test_answers a ON a.test_result_id = r.id
    JOIN public.questions q ON q.id = a.question_id
    WHERE r.id = p_result_id
      AND (r.user_id = auth.uid() OR public.is_any_admin());
$$;

REVOKE EXECUTE ON FUNCTION public.start_quiz(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.start_custom_test(boolean, text[], uuid[], text[], text, text, int) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.submit_test(uuid, int[], text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.test_review_questions(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_quiz(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_custom_test(boolean, text[], uuid[], text[], text, text, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_test(uuid, int[], text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.test_review_questions(uuid) TO authenticated;


-- ===== 6. Students can't change their own plan =====
-- The plan decides LOCOMOTIVE Original questions in Create Test, and students
-- may edit the rest of their own profile.
CREATE OR REPLACE FUNCTION public.prevent_plan_self_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.plan IS NOT DISTINCT FROM OLD.plan THEN
        RETURN NEW;
    END IF;
    -- The service role (server code), the SQL Editor (no user) and admins may.
    IF current_setting('role', true) = 'service_role' OR auth.uid() IS NULL OR public.is_any_admin() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Permission denied: the plan can’t be changed here' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_plan_self_change ON public.profiles;
CREATE TRIGGER trg_prevent_plan_self_change
    BEFORE UPDATE OF plan ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_plan_self_change();


-- ===== 7. Create Test's question counts =====
-- One row per course and topic (topic_id null = the course's untagged
-- questions), for the questions Create Test can draw: paid courses are left
-- out, so they drop off its list. Runs with its owner's rights, since students
-- can't read the questions table (it only exposes counts).
CREATE OR REPLACE VIEW public.question_topic_counts
WITH (security_invoker = false) AS
SELECT subject AS course_name, topic_id, count(*)::int AS questions
FROM public.questions
WHERE NOT public.in_paid_course(subject)
GROUP BY subject, topic_id;

GRANT SELECT ON public.question_topic_counts TO anon, authenticated;
