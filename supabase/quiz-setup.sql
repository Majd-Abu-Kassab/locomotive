-- ============================================
-- LOCOMOTIVE — Quiz setup: difficulty levels, how many questions, and
-- 4 uses per question
-- Run this ENTIRE file in the Supabase SQL Editor BEFORE the new code goes
-- live. Safe to run again. The site keeps working in between: the current
-- quiz page starts quizzes the same way (all levels, every question).
-- Needs secure-questions.sql (already run).
-- ============================================
--
-- What the client decided (2026-12-07). This replaces the "3 attempts per
-- exam" plan:
--   * Before a quiz, a student picks the difficulty levels (Easy = easy,
--     Moderate = medium, Difficult = hard) and how many questions. Fewer
--     than all: the least-used questions first, at random among equals.
--   * Each question can be used in 4 quizzes. Every submitted course quiz is
--     one use of each question in it, answered or not. After its 4th use a
--     question leaves the student's quizzes and goes to their review list,
--     with its answer and explanation.
--   * Admins aren't limited and their quizzes don't count. A super admin can
--     give a student a quiz's uses back.
--   * Uses count from when this goes live. Create Test isn't limited.

-- ===== 1. Uses: how many submitted quizzes each question was in, per student =====
CREATE TABLE IF NOT EXISTS public.question_uses (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    question_id text NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
    uses int NOT NULL DEFAULT 0,
    last_used_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, question_id)
);
CREATE INDEX IF NOT EXISTS question_uses_question_idx ON public.question_uses (question_id);

-- Only the functions below use it: no policies, no direct access.
ALTER TABLE public.question_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.question_uses FROM anon, authenticated;

-- How many quizzes a question can be used in.
CREATE OR REPLACE FUNCTION public.question_use_limit()
RETURNS int LANGUAGE sql IMMUTABLE AS $$ SELECT 4 $$;
GRANT EXECUTE ON FUNCTION public.question_use_limit() TO authenticated;


-- ===== 2. Helpers (not callable through the API) =====

-- Stops unless the signed-in student may open this quiz (same rule and
-- messages as before).
CREATE OR REPLACE FUNCTION public.check_quiz_access(p_lesson_id text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_user uuid := auth.uid();
    v_module text;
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
END;
$$;

-- The quiz's questions for the signed-in student: level, and whether they're
-- still available (admins: always).
CREATE OR REPLACE FUNCTION public.my_quiz_questions(p_lesson_id text)
RETURNS TABLE (id text, level text, created_at timestamptz, uses int, available boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT q.id, q.difficulty, q.created_at, coalesce(u.uses, 0),
           public.is_any_admin() OR coalesce(u.uses, 0) < public.question_use_limit()
    FROM public.questions q
    LEFT JOIN public.question_uses u ON u.question_id = q.id AND u.user_id = auth.uid()
    WHERE q.lesson_id = p_lesson_id;
$$;

REVOKE EXECUTE ON FUNCTION public.check_quiz_access(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.my_quiz_questions(text) FROM PUBLIC, anon, authenticated;


-- ===== 3. The setup panel: what's left in a quiz =====
-- { use_limit, limited, total, used_up, available: { easy, medium, hard } }
CREATE OR REPLACE FUNCTION public.quiz_overview(p_lesson_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.check_quiz_access(p_lesson_id);
    RETURN (
        SELECT jsonb_build_object(
            'use_limit', public.question_use_limit(),
            'limited', NOT public.is_any_admin(),
            'total', count(*),
            'used_up', count(*) FILTER (WHERE NOT available),
            'available', jsonb_build_object(
                'easy', count(*) FILTER (WHERE available AND level = 'easy'),
                'medium', count(*) FILTER (WHERE available AND level = 'medium'),
                'hard', count(*) FILTER (WHERE available AND level = 'hard')
            )
        )
        FROM public.my_quiz_questions(p_lesson_id)
    );
END;
$$;


-- ===== 4. Starting a quiz =====
-- The quiz's available questions at the chosen levels (null = all levels),
-- at most p_count of them (null = all): the least-used first, at random among
-- equals, then in the quiz's own order. Returns { session_id, questions }
-- (session_id null when nothing is left).
DROP FUNCTION IF EXISTS public.start_quiz(text);
CREATE OR REPLACE FUNCTION public.start_quiz(
    p_lesson_id text,
    p_levels text[] DEFAULT NULL,
    p_count int DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ids text[];
    v_session uuid;
BEGIN
    PERFORM public.check_quiz_access(p_lesson_id);

    WITH picked AS (
        SELECT id, created_at
        FROM public.my_quiz_questions(p_lesson_id)
        WHERE available
          AND (coalesce(cardinality(p_levels), 0) = 0 OR level = ANY (p_levels))
        ORDER BY uses, random()
        LIMIT CASE WHEN p_count > 0 THEN p_count END
    )
    SELECT array_agg(id ORDER BY created_at, id) INTO v_ids FROM picked;

    IF v_ids IS NULL THEN
        RETURN jsonb_build_object('session_id', NULL, 'questions', '[]'::jsonb);
    END IF;

    INSERT INTO public.test_sessions (user_id, question_ids, lesson_id)
    VALUES (auth.uid(), v_ids, p_lesson_id)
    RETURNING id INTO v_session;
    RETURN jsonb_build_object('session_id', v_session, 'questions', public.questions_without_answers(v_ids));
END;
$$;


-- ===== 5. Submitting: as before, plus a course quiz uses its questions =====
-- Adds "used_up_now": how many of the quiz's questions reached their last use
-- with this submit (they're in the review list from now on).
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
    v_used_up int := 0;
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

    -- A course quiz is one use of each of its questions, answered or not.
    -- Admins' quizzes don't count.
    IF s.lesson_id IS NOT NULL AND NOT public.is_any_admin() THEN
        WITH bumped AS (
            INSERT INTO public.question_uses (user_id, question_id, uses, last_used_at)
            SELECT v_user, m.question_id, 1, now()
            FROM public.mark_answers(s.question_ids, p_answers) m
            ON CONFLICT (user_id, question_id)
            DO UPDATE SET uses = public.question_uses.uses + 1, last_used_at = now()
            RETURNING uses
        )
        SELECT count(*) FILTER (WHERE uses = public.question_use_limit()) INTO v_used_up FROM bumped;
    END IF;

    UPDATE public.test_sessions
    SET submitted_at = now(), test_result_id = v_result
    WHERE id = s.id;

    RETURN public.test_outcome(v_result) || jsonb_build_object('used_up_now', v_used_up);
END;
$$;


-- ===== 6. The review list: a quiz's used-up questions, with answers =====
CREATE OR REPLACE FUNCTION public.quiz_review_list(p_lesson_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.check_quiz_access(p_lesson_id);
    RETURN (
        SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.created_at, q.id), '[]'::jsonb)
        FROM public.questions q
        JOIN public.question_uses u ON u.question_id = q.id AND u.user_id = auth.uid()
        WHERE q.lesson_id = p_lesson_id
          AND u.uses >= public.question_use_limit()
    );
END;
$$;


-- ===== 7. Admin: a student's quiz uses, and giving a quiz's uses back =====
-- Super admins only (the Users tab).
-- One row per quiz the student has used questions in.
CREATE OR REPLACE FUNCTION public.admin_quiz_uses(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF public.is_super_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'Only super admins can see quiz uses.' USING ERRCODE = '42501';
    END IF;
    RETURN (
        SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.course, r.quiz), '[]'::jsonb)
        FROM (
            SELECT t.id AS lesson_id, t.name AS quiz, c.name AS course,
                   (SELECT count(*) FROM public.questions x WHERE x.lesson_id = t.id) AS questions,
                   count(*) AS used,
                   count(*) FILTER (WHERE u.uses >= public.question_use_limit()) AS used_up,
                   max(u.last_used_at) AS last_used_at
            FROM public.question_uses u
            JOIN public.questions q ON q.id = u.question_id
            JOIN public.topics t ON t.id = q.lesson_id
            JOIN public.modules m ON m.id = t.module_id
            JOIN public.courses c ON c.id = m.course_id
            WHERE u.user_id = p_user AND u.uses > 0
            GROUP BY t.id, t.name, c.name
        ) r
    );
END;
$$;

-- Back to 0 uses on every question of one quiz. Returns how many questions
-- had uses.
CREATE OR REPLACE FUNCTION public.admin_reset_quiz_uses(p_user uuid, p_lesson_id text)
RETURNS int LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_n int;
BEGIN
    IF public.is_super_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'Only super admins can give quiz uses back.' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.question_uses u
    USING public.questions q
    WHERE u.user_id = p_user AND u.question_id = q.id AND q.lesson_id = p_lesson_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END;
$$;


-- ===== 8. Who can call what =====
REVOKE EXECUTE ON FUNCTION public.quiz_overview(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.start_quiz(text, text[], int) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.submit_test(uuid, int[], text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.quiz_review_list(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_quiz_uses(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_reset_quiz_uses(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quiz_overview(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_quiz(text, text[], int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_test(uuid, int[], text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.quiz_review_list(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_quiz_uses(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_quiz_uses(uuid, text) TO authenticated;

-- So the API sees the new start_quiz straight away.
NOTIFY pgrst, 'reload schema';

-- Check: should list the six functions and the question_uses table.
SELECT 'function' AS kind, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS arguments
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('quiz_overview', 'start_quiz', 'submit_test', 'quiz_review_list', 'admin_quiz_uses', 'admin_reset_quiz_uses')
UNION ALL
SELECT 'table', tablename, NULL FROM pg_tables WHERE schemaname = 'public' AND tablename = 'question_uses'
ORDER BY 1, 2;
