-- ============================================
-- LOCOMOTIVE — Subjects inside each Study Block
-- Run this ENTIRE file in the Supabase SQL Editor BEFORE deploying the code
-- that uses it (saving a topic in the admin writes this column). Safe to
-- re-run.
-- ============================================
--
-- The client wants Course › Study Block › Subject › Topic (2026-12-04).
-- Study Blocks stay as they are, since they're what students buy. Each lesson
-- (a row in public.topics) can now have a subject, and the lessons in a block
-- are shown grouped by subject. The subjects are the course's question
-- subjects (question-topics.sql), so there's one list per course. Lessons
-- with no subject are listed first in their block, with no heading.
--
-- Deleting a subject never deletes lessons: they stay in their block without
-- a subject.

-- ===== 1. The link =====
ALTER TABLE public.topics
    ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.question_subjects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS topics_subject_id_idx ON public.topics (subject_id);

-- ===== 2. Give the lessons we already have a subject =====
-- Only lessons with no subject are touched. Re-running this never changes a
-- subject an admin set, but it does fill in one an admin cleared, if a rule
-- below finds one. Lessons no rule matches stay without a subject for an
-- admin to set.
--
-- a) A quiz takes the subject of its questions' topics, when they all
--    share one subject.
-- b) Any other lesson takes the subject of a quiz in the same block with
--    the same name once the type is dropped: "Polynomials - Lecture 1",
--    "Polynomials 1 - Presentation" and "Polynomials - Study Note" all
--    follow "Polynomials Exam".
-- c) Failing that, a lesson whose name (type dropped) is a question topic
--    in its course takes that topic's subject, e.g. "Basic Concepts of
--    Chemistry" → Chemistry.
DO $$
BEGIN
    DROP TABLE IF EXISTS pg_temp.lesson_subject_fill;
    CREATE TEMP TABLE lesson_subject_fill AS
    SELECT t.id, t.module_id, m.course_id, t.lesson_type, t.subject_id,
           -- The name without its type: " - Lecture 1", " 1 - Presentation", " Exam"…
           lower(btrim(regexp_replace(t.name,
               '\s*(\d+\s*)?(-\s*)?\m(lecture|presentation|study notes?|notes?|exam)\M.*$', '', 'i'))) AS stem
    FROM public.topics t
    JOIN public.modules m ON m.id = t.module_id;

    -- a) Quizzes, from their questions.
    UPDATE lesson_subject_fill f
    SET subject_id = q.subject_id
    FROM (
        SELECT q.lesson_id, min(qt.subject_id::text)::uuid AS subject_id
        FROM public.questions q
        JOIN public.question_topics qt ON qt.id = q.topic_id
        GROUP BY q.lesson_id
        HAVING count(DISTINCT qt.subject_id) = 1
    ) q
    JOIN public.question_subjects s ON s.id = q.subject_id
    WHERE f.subject_id IS NULL AND f.lesson_type = 'quiz'
      AND q.lesson_id = f.id AND s.course_id = f.course_id;

    -- b) Other lessons, from a quiz in the same block with the same name.
    UPDATE lesson_subject_fill f
    SET subject_id = match.subject_id
    FROM (
        SELECT f2.id, min(quiz.subject_id::text)::uuid AS subject_id
        FROM lesson_subject_fill f2
        JOIN lesson_subject_fill quiz
          ON quiz.module_id = f2.module_id AND quiz.stem = f2.stem
         AND quiz.lesson_type = 'quiz' AND quiz.subject_id IS NOT NULL AND quiz.id <> f2.id
        WHERE f2.subject_id IS NULL AND f2.stem <> ''
        GROUP BY f2.id
        HAVING count(DISTINCT quiz.subject_id) = 1
    ) match
    WHERE f.id = match.id;

    -- c) The rest, from a question topic of the same name in the course.
    UPDATE lesson_subject_fill f
    SET subject_id = match.subject_id
    FROM (
        SELECT f2.id, min(s.id::text)::uuid AS subject_id
        FROM lesson_subject_fill f2
        JOIN public.question_subjects s ON s.course_id = f2.course_id
        JOIN public.question_topics qt ON qt.subject_id = s.id AND lower(btrim(qt.name)) = f2.stem
        WHERE f2.subject_id IS NULL AND f2.stem <> ''
        GROUP BY f2.id
        HAVING count(DISTINCT s.id) = 1
    ) match
    WHERE f.id = match.id;

    UPDATE public.topics t
    SET subject_id = f.subject_id
    FROM lesson_subject_fill f
    WHERE t.id = f.id AND t.subject_id IS NULL AND f.subject_id IS NOT NULL;

    DROP TABLE lesson_subject_fill;
END $$;

-- ===== 3. Check =====
-- Every lesson with its subject (empty = none yet), in the order students see.
SELECT c.name AS course, m.name AS study_block, coalesce(s.name, '') AS subject,
       t.name AS lesson, t.lesson_type
FROM public.topics t
JOIN public.modules m ON m.id = t.module_id
JOIN public.courses c ON c.id = m.course_id
LEFT JOIN public.question_subjects s ON s.id = t.subject_id
ORDER BY c.sort_order, m.sort_order, s.id IS NOT NULL, s.sort_order, s.name, t.sort_order;
