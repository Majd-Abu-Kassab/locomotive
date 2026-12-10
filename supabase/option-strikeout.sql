-- Option strike-out: students cross out answer options they've ruled out
-- during a test, and see them again in review and in Performance.
--
-- Run in the Supabase SQL Editor AFTER secure-questions.sql and
-- quiz-setup.sql. Safe to run more than once.
--
--   1. test_answers.eliminated: the options struck on each question of a
--      test (0 = A … 4 = E). Empty = none struck. NULL = taken before
--      strike-out existed.
--   2. submit_test takes the struck options with the answers (p_eliminated).
--      It moved here from quiz-setup.sql, so re-running that can't undo this.
--   3. quiz_review_list also returns each past quiz attempt at a used-up
--      question (answer and struck options). Moved here from quiz-setup.sql.
--   4. my_elimination_stats(): the strike-out numbers for Performance.
--
-- Struck options never change the score: only the picked answer is marked.


-- ===== 1. Struck options on each answer =====
ALTER TABLE public.test_answers ADD COLUMN IF NOT EXISTS eliminated smallint[];

-- One question's struck options as the test page sends them: a JSON list of
-- option numbers. Anything else is dropped; sorted, no repeats.
CREATE OR REPLACE FUNCTION public.clean_eliminated(p jsonb)
RETURNS smallint[] LANGUAGE sql IMMUTABLE AS $$
    SELECT coalesce(array_agg(DISTINCT e.v::smallint ORDER BY e.v::smallint), '{}')
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END) AS e(v)
    WHERE e.v ~ '^[0-9]$';
$$;
REVOKE EXECUTE ON FUNCTION public.clean_eliminated(jsonb) FROM PUBLIC, anon, authenticated;


-- ===== 2. Submitting: as before, plus the struck options =====
-- p_eliminated[i] is the list of options struck on the i-th question.
-- Left out (older page): nothing is recorded for strike-out.
DROP FUNCTION IF EXISTS public.submit_test(uuid, int[], text, text, text);
CREATE OR REPLACE FUNCTION public.submit_test(
    p_session_id uuid,
    p_answers int[],
    p_name text,
    p_duration text,
    p_mode text,
    p_eliminated jsonb DEFAULT NULL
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

    -- The picked option is never also struck.
    INSERT INTO public.test_answers (test_result_id, question_id, selected_answer, is_correct, position, eliminated)
    SELECT v_result, m.question_id, m.picked, m.is_correct, m.ord - 1,
           CASE WHEN p_eliminated IS NOT NULL
                THEN array_remove(public.clean_eliminated(p_eliminated -> (m.ord - 1)), m.picked::smallint)
           END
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


-- ===== 3. The review list: a quiz's used-up questions, with answers =====
-- Each question also lists the student's past attempts at it in this quiz,
-- oldest first: when, the option picked (null = none) and the options struck
-- (null = before strike-out existed).
CREATE OR REPLACE FUNCTION public.quiz_review_list(p_lesson_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.check_quiz_access(p_lesson_id);
    RETURN (
        SELECT coalesce(jsonb_agg(
            to_jsonb(q) || jsonb_build_object('attempts', (
                SELECT coalesce(jsonb_agg(jsonb_build_object(
                    'date', r.date, 'picked', a.selected_answer, 'eliminated', a.eliminated
                ) ORDER BY r.date, r.id), '[]'::jsonb)
                FROM public.test_answers a
                JOIN public.test_results r ON r.id = a.test_result_id AND r.user_id = auth.uid()
                JOIN public.test_sessions ts ON ts.test_result_id = r.id AND ts.lesson_id = p_lesson_id
                WHERE a.question_id = q.id
            ))
            ORDER BY q.created_at, q.id
        ), '[]'::jsonb)
        FROM public.questions q
        JOIN public.question_uses u ON u.question_id = q.id AND u.user_id = auth.uid()
        WHERE q.lesson_id = p_lesson_id
          AND u.uses >= public.question_use_limit()
    );
END;
$$;


-- ===== 4. Strike-out numbers for Performance =====
-- The signed-in student's answers since strike-out existed, overall and per
-- subject (the question's tag: Biology, Chemistry…; 'Other' if untagged).
-- Counts only; the page works out the shares:
--   wrong              answered, and wrong
--   wrong_struck_key   … with the correct option struck
--   wrong_from_two     … with exactly 3 options struck, the correct one not
--   struck             options struck
--   struck_wrong       … that were in fact wrong
CREATE OR REPLACE FUNCTION public.my_elimination_stats()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH a AS (
        SELECT coalesce(qs.name, 'Other') AS subject,
               a.is_correct,
               a.eliminated,
               coalesce(q.correct_answer::smallint = ANY (a.eliminated), false) AS struck_key
        FROM public.test_answers a
        JOIN public.test_results r ON r.id = a.test_result_id
        JOIN public.questions q ON q.id = a.question_id
        LEFT JOIN public.question_topics qt ON qt.id = q.topic_id
        LEFT JOIN public.question_subjects qs ON qs.id = qt.subject_id
        WHERE r.user_id = auth.uid() AND a.eliminated IS NOT NULL
    ), t AS (
        SELECT subject,
               count(*) AS answers,
               count(*) FILTER (WHERE is_correct = false) AS wrong,
               count(*) FILTER (WHERE is_correct = false AND struck_key) AS wrong_struck_key,
               count(*) FILTER (WHERE is_correct = false AND cardinality(eliminated) = 3 AND NOT struck_key) AS wrong_from_two,
               coalesce(sum(cardinality(eliminated)), 0) AS struck,
               coalesce(sum(cardinality(eliminated)), 0) - count(*) FILTER (WHERE struck_key) AS struck_wrong
        FROM a
        GROUP BY ROLLUP (subject)
    )
    SELECT jsonb_build_object(
        'overall', coalesce((SELECT to_jsonb(t) - 'subject' FROM t WHERE subject IS NULL), '{}'::jsonb),
        'subjects', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.subject) FROM t WHERE subject IS NOT NULL), '[]'::jsonb)
    );
$$;


-- ===== 5. Who can call what =====
REVOKE EXECUTE ON FUNCTION public.submit_test(uuid, int[], text, text, text, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.quiz_review_list(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_elimination_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_test(uuid, int[], text, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.quiz_review_list(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_elimination_stats() TO authenticated;

-- So the API sees the new submit_test straight away.
NOTIFY pgrst, 'reload schema';

-- Check: should list submit_test (ending in p_eliminated jsonb), quiz_review_list,
-- my_elimination_stats and the new column.
SELECT 'function' AS kind, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS detail
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('submit_test', 'quiz_review_list', 'my_elimination_stats')
UNION ALL
SELECT 'column', 'test_answers.' || column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'test_answers' AND column_name = 'eliminated'
ORDER BY 1, 2;
