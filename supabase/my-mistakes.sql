-- My Mistakes: every question a student got wrong or skipped in a submitted
-- test, on one page to go back over. Review only: nothing is answered again,
-- nothing is scored, and no question use is counted.
--
-- Run in the Supabase SQL Editor AFTER option-strikeout.sql. Safe to run
-- more than once.
--
-- The entries are worked out from the answers already saved with each test
-- (test_answers). So tests taken before this existed are included straight
-- away, an abandoned test (never submitted) adds nothing, and submitting a
-- test needs no change. Only the student's own choices are stored:
--
--   1. mistake_reviews: the reason picked and when it was marked as
--      understood, per student and question.
--   2. questions.content_updated_at: when an admin last changed a question's
--      text, options, answer, explanation or picture, for the "This question
--      was updated" note.
--   3. can_see_question(): whether the student still has access to the
--      question's quiz. Without it the entry is locked (kept, not shown).
--   4. mistake_entries(): one row per question (internal).
--   5. my_mistakes(): the list, 20 at a time, with the count on each tab.
--   6. my_mistake_filters() and my_mistakes_to_review(): the filter choices,
--      and the number waiting for the dashboard.
--   7. my_mistake(): one entry, opened.
--   8. set_mistake_reason() and set_mistake_understood().
--   9. my_mistake_reasons(): "Why I lose points" on Performance.
--
-- How an entry is worked out, per student and question:
--   * It exists once the question was answered wrongly or left unanswered in
--     a submitted test. "wrong" if it was ever answered wrongly, otherwise
--     "skipped".
--   * The attempt shown is the latest wrong one (the latest skip for a
--     skipped entry), with its picked and struck options.
--   * Understood = marked as understood after that attempt. Wrong again later
--     puts it back in To review (a skipped one: skipped again).
--   * Later answered correctly = a correct answer after that attempt.


-- ===== 1. The student's own choices =====
CREATE TABLE IF NOT EXISTS public.mistake_reviews (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    question_id text NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
    -- null = no reason picked yet
    reason text CHECK (reason IN ('unknown', 'misread', 'careless', 'guessed', 'time')),
    understood_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, question_id)
);
-- No policies: read and written only through the functions below.
ALTER TABLE public.mistake_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mistake_reviews FROM anon, authenticated;


-- ===== 2. When a question's content last changed =====
-- Set only when what a student sees changes, so retagging a question's topic
-- or re-uploading the same file doesn't mark it as updated.
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS content_updated_at timestamptz;

CREATE OR REPLACE FUNCTION public.questions_content_updated()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.stem IS DISTINCT FROM OLD.stem
       OR NEW.options::text IS DISTINCT FROM OLD.options::text
       OR NEW.correct_answer IS DISTINCT FROM OLD.correct_answer
       OR NEW.explanation IS DISTINCT FROM OLD.explanation
       OR NEW.image_url IS DISTINCT FROM OLD.image_url THEN
        NEW.content_updated_at := now();
    ELSE
        NEW.content_updated_at := OLD.content_updated_at;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS questions_content_updated ON public.questions;
CREATE TRIGGER questions_content_updated
    BEFORE UPDATE ON public.questions
    FOR EACH ROW EXECUTE FUNCTION public.questions_content_updated();


-- ===== 3. Access to a question =====
-- The same rule as starting the question's quiz (check_quiz_access): its
-- module is free, or the student has active or granted access to a section
-- with it. A question in no quiz follows Create Test's rule. Admins see all.
CREATE OR REPLACE FUNCTION public.can_see_question(p_user uuid, p_lesson_id text, p_subject text, p_source text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE
        WHEN public.is_any_admin() THEN true
        WHEN EXISTS (SELECT 1 FROM public.topics t WHERE t.id = p_lesson_id) THEN EXISTS (
            SELECT 1 FROM public.topics t
            WHERE t.id = p_lesson_id AND public.can_open_module(p_user, t.module_id))
        ELSE NOT public.in_paid_course(p_subject)
             AND (p_source IS DISTINCT FROM 'locomotive-original' OR public.has_premium_questions(p_user))
    END;
$$;
REVOKE EXECUTE ON FUNCTION public.can_see_question(uuid, text, text, text) FROM PUBLIC, anon, authenticated;


-- ===== 4. The entries (internal) =====
-- p_question narrows it to one question (opening an entry).
CREATE OR REPLACE FUNCTION public.mistake_entries(p_user uuid, p_question text DEFAULT NULL)
RETURNS TABLE (
    question_id text,
    kind text,
    times_wrong int,
    times_skipped int,
    result_id uuid,
    test_name text,
    last_at timestamptz,
    first_at timestamptz,
    picked int,
    eliminated smallint[],
    eliminated_correct boolean,
    later_correct boolean,
    reason text,
    understood boolean,
    updated boolean,
    locked boolean,
    subject text,
    topic_id uuid,
    topic text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH ans AS (
        SELECT a.question_id, a.selected_answer, a.is_correct, a.eliminated,
               r.id AS result_id, r.name AS test_name, r.date AS at
        FROM public.test_results r
        JOIN public.test_answers a ON a.test_result_id = r.id
        WHERE r.user_id = p_user
          AND (p_question IS NULL OR a.question_id = p_question)
    ),
    counts AS (
        SELECT ans.question_id,
               (count(*) FILTER (WHERE ans.is_correct = false))::int AS times_wrong,
               (count(*) FILTER (WHERE ans.is_correct IS NULL))::int AS times_skipped,
               min(ans.at) FILTER (WHERE ans.is_correct IS NOT TRUE) AS first_at
        FROM ans
        GROUP BY ans.question_id
        HAVING bool_or(ans.is_correct IS NOT TRUE)
    ),
    shown AS (
        SELECT DISTINCT ON (a.question_id)
               a.*, c.times_wrong, c.times_skipped, c.first_at
        FROM ans a
        JOIN counts c ON c.question_id = a.question_id
        WHERE CASE WHEN c.times_wrong > 0 THEN a.is_correct = false ELSE a.is_correct IS NULL END
        ORDER BY a.question_id, a.at DESC, a.result_id DESC
    )
    SELECT s.question_id,
           CASE WHEN s.times_wrong > 0 THEN 'wrong' ELSE 'skipped' END,
           s.times_wrong,
           s.times_skipped,
           s.result_id,
           s.test_name,
           s.at,
           s.first_at,
           s.selected_answer,
           s.eliminated,
           coalesce(q.correct_answer::smallint = ANY (s.eliminated), false),
           EXISTS (SELECT 1 FROM ans c WHERE c.question_id = s.question_id AND c.is_correct AND c.at > s.at),
           mr.reason,
           coalesce(mr.understood_at >= s.at, false),
           coalesce(q.content_updated_at > s.at, false),
           NOT public.can_see_question(p_user, q.lesson_id, q.subject, q.source),
           coalesce(qs.name, 'Other'),
           q.topic_id,
           qt.name
    FROM shown s
    JOIN public.questions q ON q.id = s.question_id
    LEFT JOIN public.question_topics qt ON qt.id = q.topic_id
    LEFT JOIN public.question_subjects qs ON qs.id = qt.subject_id
    LEFT JOIN public.mistake_reviews mr ON mr.user_id = p_user AND mr.question_id = s.question_id;
$$;
REVOKE EXECUTE ON FUNCTION public.mistake_entries(uuid, text) FROM PUBLIC, anon, authenticated;


-- ===== 5. The list =====
-- Tabs: to_review (wrong, not yet understood), skipped (only ever skipped,
-- not yet understood), understood. Filters can be combined; p_reason 'none'
-- = no reason picked. p_test_id = questions wrong or skipped in that test.
-- Sorted newest first, or by times wrong. Locked entries are left out and
-- counted separately. Each item carries only the first line of the question.
CREATE OR REPLACE FUNCTION public.my_mistakes(
    p_tab text DEFAULT 'to_review',
    p_subject text DEFAULT NULL,
    p_topic_id uuid DEFAULT NULL,
    p_test_id uuid DEFAULT NULL,
    p_reason text DEFAULT NULL,
    p_sort text DEFAULT 'newest',
    p_offset int DEFAULT 0,
    p_limit int DEFAULT 20
)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH e AS (
        SELECT m.*,
               CASE WHEN m.understood THEN 'understood'
                    WHEN m.kind = 'skipped' THEN 'skipped'
                    ELSE 'to_review' END AS tab
        FROM public.mistake_entries(auth.uid()) m
    ),
    f AS (
        SELECT e.* FROM e
        WHERE NOT e.locked
          AND (p_subject IS NULL OR e.subject = p_subject)
          AND (p_topic_id IS NULL OR e.topic_id = p_topic_id)
          AND (p_reason IS NULL OR e.reason = p_reason OR (p_reason = 'none' AND e.reason IS NULL))
          AND (p_test_id IS NULL OR EXISTS (
                SELECT 1
                FROM public.test_answers a
                JOIN public.test_results r ON r.id = a.test_result_id
                WHERE a.test_result_id = p_test_id
                  AND r.user_id = auth.uid()
                  AND a.question_id = e.question_id
                  AND a.is_correct IS NOT TRUE))
    ),
    ranked AS (
        SELECT f.*, row_number() OVER (
                   ORDER BY CASE WHEN p_sort = 'times_wrong' THEN f.times_wrong END DESC NULLS LAST,
                            f.last_at DESC, f.question_id) AS ord
        FROM f
        WHERE f.tab = p_tab
    ),
    page AS (
        SELECT * FROM ranked
        WHERE ord > greatest(coalesce(p_offset, 0), 0)
          AND ord <= greatest(coalesce(p_offset, 0), 0) + least(greatest(coalesce(p_limit, 20), 1), 50)
    )
    SELECT jsonb_build_object(
        'counts', jsonb_build_object(
            'to_review', (SELECT count(*) FROM f WHERE f.tab = 'to_review'),
            'skipped', (SELECT count(*) FROM f WHERE f.tab = 'skipped'),
            'understood', (SELECT count(*) FROM f WHERE f.tab = 'understood')
        ),
        'locked', (SELECT count(*) FROM e WHERE e.locked),
        'items', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'question_id', p.question_id,
                       'preview', x.line,
                       'truncated', x.more,
                       'subject', p.subject,
                       'topic', p.topic,
                       'test_name', p.test_name,
                       'at', p.last_at,
                       'kind', p.kind,
                       'tab', p.tab,
                       'times_wrong', p.times_wrong,
                       'reason', p.reason,
                       'eliminated_correct', p.eliminated_correct,
                       'later_correct', p.later_correct,
                       'updated', p.updated
                   ) ORDER BY p.ord)
            FROM page p
            JOIN public.questions q ON q.id = p.question_id
            -- First line of the question, pictures left out, at most 160 characters.
            CROSS JOIN LATERAL (
                SELECT btrim(regexp_replace(split_part(btrim(q.stem, E' \t\r\n'), E'\n', 1), '!\[[^\]]*\]\([^)]*\)|\r', '', 'g')) AS first
            ) l
            CROSS JOIN LATERAL (
                SELECT left(l.first, 160) AS line,
                       length(l.first) > 160 OR position(E'\n' IN btrim(q.stem, E' \t\r\n')) > 0 AS more
            ) x
        ), '[]'::jsonb)
    );
$$;


-- ===== 6. Filter choices, and the number waiting =====
-- Subjects, topics and tests that have at least one (unlocked) entry.
CREATE OR REPLACE FUNCTION public.my_mistake_filters()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH e AS (
        SELECT * FROM public.mistake_entries(auth.uid()) WHERE NOT locked
    )
    SELECT jsonb_build_object(
        'subjects', coalesce((SELECT jsonb_agg(s ORDER BY s) FROM (SELECT DISTINCT e.subject AS s FROM e) x), '[]'::jsonb),
        'topics', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', x.topic_id, 'name', x.topic, 'subject', x.subject) ORDER BY x.subject, x.topic)
            FROM (SELECT DISTINCT e.topic_id, e.topic, e.subject FROM e WHERE e.topic_id IS NOT NULL) x
        ), '[]'::jsonb),
        'tests', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'date', r.date) ORDER BY r.date DESC)
            FROM public.test_results r
            WHERE r.user_id = auth.uid()
              AND EXISTS (
                  SELECT 1 FROM public.test_answers a
                  JOIN e ON e.question_id = a.question_id
                  WHERE a.test_result_id = r.id AND a.is_correct IS NOT TRUE)
        ), '[]'::jsonb)
    );
$$;

-- For the dashboard card: wrong answers waiting in To review.
CREATE OR REPLACE FUNCTION public.my_mistakes_to_review()
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT count(*)::int
    FROM public.mistake_entries(auth.uid())
    WHERE kind = 'wrong' AND NOT understood AND NOT locked;
$$;


-- ===== 7. One entry, opened =====
-- The whole question (answer and explanation included: the page covers them
-- until "Show answer"), with the attempt shown. Null if the student has no
-- entry for it, or it's locked.
CREATE OR REPLACE FUNCTION public.my_mistake(p_question_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT jsonb_build_object(
        'question', to_jsonb(q) - 'content_updated_at',
        'subject', e.subject,
        'topic', e.topic,
        'test_name', e.test_name,
        'at', e.last_at,
        'kind', e.kind,
        'times_wrong', e.times_wrong,
        'picked', e.picked,
        'eliminated', e.eliminated,
        'eliminated_correct', e.eliminated_correct,
        'later_correct', e.later_correct,
        'reason', e.reason,
        'understood', e.understood,
        'updated', e.updated
    )
    FROM public.mistake_entries(auth.uid(), p_question_id) e
    JOIN public.questions q ON q.id = e.question_id
    WHERE NOT e.locked;
$$;


-- ===== 8. The student's choices =====
-- Why it went wrong (null clears it). Only for questions answered wrongly.
CREATE OR REPLACE FUNCTION public.set_mistake_reason(p_question_id text, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to review your mistakes.' USING ERRCODE = '28000';
    END IF;
    IF p_reason IS NOT NULL AND p_reason NOT IN ('unknown', 'misread', 'careless', 'guessed', 'time') THEN
        RAISE EXCEPTION 'Unknown reason.' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.mistake_entries(auth.uid(), p_question_id)
        WHERE kind = 'wrong' AND NOT locked
    ) THEN
        RAISE EXCEPTION 'This mistake can’t be found.' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.mistake_reviews (user_id, question_id, reason)
    VALUES (auth.uid(), p_question_id, p_reason)
    ON CONFLICT (user_id, question_id)
    DO UPDATE SET reason = EXCLUDED.reason, updated_at = now();
END;
$$;

-- Moves the entry to Understood (true) or back to To review / Skipped (false).
CREATE OR REPLACE FUNCTION public.set_mistake_understood(p_question_id text, p_understood boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to review your mistakes.' USING ERRCODE = '28000';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.mistake_entries(auth.uid(), p_question_id) WHERE NOT locked
    ) THEN
        RAISE EXCEPTION 'This mistake can’t be found.' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.mistake_reviews (user_id, question_id, understood_at)
    VALUES (auth.uid(), p_question_id, CASE WHEN p_understood THEN now() END)
    ON CONFLICT (user_id, question_id)
    DO UPDATE SET understood_at = EXCLUDED.understood_at, updated_at = now();
END;
$$;


-- ===== 9. Performance: why I lose points =====
-- Questions answered wrongly, overall and per subject: how many have a
-- reason, how many per reason, and how many of those had the correct option
-- struck. The page shows the shares of the ones with a reason.
CREATE OR REPLACE FUNCTION public.my_mistake_reasons()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH e AS (
        SELECT * FROM public.mistake_entries(auth.uid()) WHERE kind = 'wrong'
    ), t AS (
        SELECT e.subject,
               count(*) AS wrong,
               count(*) FILTER (WHERE e.reason IS NOT NULL) AS counted,
               count(*) FILTER (WHERE e.reason = 'unknown') AS unknown,
               count(*) FILTER (WHERE e.reason = 'misread') AS misread,
               count(*) FILTER (WHERE e.reason = 'careless') AS careless,
               count(*) FILTER (WHERE e.reason = 'guessed') AS guessed,
               count(*) FILTER (WHERE e.reason = 'time') AS time,
               count(*) FILTER (WHERE e.reason IS NOT NULL AND e.eliminated_correct) AS eliminated_correct
        FROM e
        GROUP BY ROLLUP (e.subject)
    )
    SELECT jsonb_build_object(
        'overall', coalesce((SELECT to_jsonb(t) - 'subject' FROM t WHERE t.subject IS NULL), '{}'::jsonb),
        'subjects', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.subject) FROM t WHERE t.subject IS NOT NULL), '[]'::jsonb)
    );
$$;


-- ===== 10. Who can call what =====
REVOKE EXECUTE ON FUNCTION public.my_mistakes(text, text, uuid, uuid, text, text, int, int) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_mistake_filters() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_mistakes_to_review() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_mistake(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_mistake_reason(text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_mistake_understood(text, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_mistake_reasons() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_mistakes(text, text, uuid, uuid, text, text, int, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_mistake_filters() TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_mistakes_to_review() TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_mistake(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_mistake_reason(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_mistake_understood(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_mistake_reasons() TO authenticated;

-- So the API sees the new functions straight away.
NOTIFY pgrst, 'reload schema';

-- Check: should list the 7 functions, the new table and the new column.
SELECT 'function' AS kind, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS detail
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('my_mistakes', 'my_mistake_filters', 'my_mistakes_to_review', 'my_mistake',
                    'set_mistake_reason', 'set_mistake_understood', 'my_mistake_reasons')
UNION ALL
SELECT 'table', 'mistake_reviews', (SELECT count(*)::text || ' rows' FROM public.mistake_reviews)
UNION ALL
SELECT 'column', 'questions.' || column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'questions' AND column_name = 'content_updated_at'
ORDER BY 1, 2;
