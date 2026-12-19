-- Notes from a question: in a test's review, "Add to Notive" puts a short
-- explanation written by the Locomotive team into the student's Notive,
-- for students who don't know that part of the topic yet. The question,
-- its options and its answer are never copied.
--
-- Run in the Supabase SQL Editor AFTER notive.sql, question-flashcards.sql
-- and my-mistakes.sql, BEFORE deploying the code that uses it. Safe to run
-- more than once, and safe with the code that is live now.
--
-- Decided by the client (Dec 2026):
--   * One explanation per question, up to 300 characters. Questions that
--     test the same point can share one (same text = same explanation).
--   * It goes in automatically: the subject's folder (Biology), then a
--     page named after the question's topic (Carbohydrates), made if
--     missing. Another explanation on the same topic goes onto the same
--     page as its own note. The same explanation is never added twice.
--   * Free Notive: 3 adds in total, then it's locked until the student has
--     paid Notive. Undo doesn't give one back. Paid: no limit. Read-only
--     (paid Notive ended): no adds.
--   * On a free account the team's text may take a page over the free
--     300-character page limit; the student just can't add more of their
--     own text to that page. The page guard allows this only for writes
--     made by add_question_note(); see notive_pages_guard below. notive.sql
--     has the same function, so either file can be re-run (keep them in step).
--
--   1. prepared_notes + question_prepared_notes: the team's explanations.
--   2. notive_question_notes: which explanations each student added, and
--      what Undo needs. notive_topic_pages: each student's page per topic.
--   3. notive_pages_guard: allows the team's text past the free limit.
--   4. question_notes_status(), add_question_note(), undo_question_note().
--   5. Admin: read, set and bulk-import explanations.


-- ===== 1. The team's explanations =====
CREATE TABLE IF NOT EXISTS public.prepared_notes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    body text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 300),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS prepared_notes_body_idx ON public.prepared_notes (md5(body));

CREATE TABLE IF NOT EXISTS public.question_prepared_notes (
    question_id text PRIMARY KEY REFERENCES public.questions(id) ON DELETE CASCADE,
    note_id uuid NOT NULL REFERENCES public.prepared_notes(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS question_prepared_notes_note_idx ON public.question_prepared_notes (note_id);

-- No policies: read and written only through the functions below, so a
-- student gets an explanation's text only by adding it.
ALTER TABLE public.prepared_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_prepared_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prepared_notes FROM anon, authenticated;
REVOKE ALL ON public.question_prepared_notes FROM anon, authenticated;

-- An explanation no question uses any more is removed. Students' copies
-- (in their pages) are not affected.
CREATE OR REPLACE FUNCTION public.prepared_note_drop_orphan()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    DELETE FROM public.prepared_notes n
    WHERE n.id = OLD.note_id
      AND NOT EXISTS (SELECT 1 FROM public.question_prepared_notes l WHERE l.note_id = OLD.note_id);
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS prepared_note_drop_orphan ON public.question_prepared_notes;
CREATE TRIGGER prepared_note_drop_orphan
    AFTER DELETE OR UPDATE OF note_id ON public.question_prepared_notes
    FOR EACH ROW EXECUTE FUNCTION public.prepared_note_drop_orphan();


-- ===== 2. The student's side =====
-- Free adds used so far (never goes down).
ALTER TABLE public.notive_accounts ADD COLUMN IF NOT EXISTS question_notes_used int NOT NULL DEFAULT 0;

-- One row per explanation a student has in their notebook. Goes when the
-- page is emptied from the bin; a page in the bin counts as gone.
CREATE TABLE IF NOT EXISTS public.notive_question_notes (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    note_id uuid NOT NULL,  -- no foreign key: the student's copy outlives the team's
    question_id text NOT NULL,
    page_id uuid NOT NULL REFERENCES public.notive_pages(id) ON DELETE CASCADE,
    added_at timestamptz NOT NULL DEFAULT now(),
    -- For Undo, while the page hasn't changed since (same revision).
    page_created boolean NOT NULL,
    before_content jsonb,
    after_revision int NOT NULL,
    PRIMARY KEY (user_id, note_id)
);
CREATE INDEX IF NOT EXISTS notive_question_notes_page_idx ON public.notive_question_notes (page_id);

-- The page each topic's explanations go to. Matched by subject and topic
-- name, so the same topic in two courses shares a page.
CREATE TABLE IF NOT EXISTS public.notive_topic_pages (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    subject text NOT NULL,   -- a Notive subject ('biology'…), or '' for none
    topic_key text NOT NULL, -- lower(topic name)
    page_id uuid NOT NULL REFERENCES public.notive_pages(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, subject, topic_key)
);
CREATE INDEX IF NOT EXISTS notive_topic_pages_page_idx ON public.notive_topic_pages (page_id);

ALTER TABLE public.notive_question_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notive_topic_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notive_question_notes FROM anon, authenticated;
REVOKE ALL ON public.notive_topic_pages FROM anon, authenticated;


-- ===== 3. Page guard (the same as notive.sql, plus the team's writes) =====
-- add_question_note() sets notive.team_note for its own writes: the page
-- then keeps its question origin, and the free character limit isn't
-- applied. Every other limit still is.
CREATE OR REPLACE FUNCTION public.notive_pages_guard()
RETURNS trigger AS $$
DECLARE
    acc text;
    content_changed boolean;
    meta_changed boolean;
    problem text;
    body text;
    cnt int;
    team boolean := coalesce(current_setting('notive.team_note', true), '') = 'on';
BEGIN
    IF TG_OP = 'UPDATE' THEN
        NEW.id := OLD.id;
        NEW.user_id := OLD.user_id;
        NEW.created_at := OLD.created_at;
        NEW.origin_kind := OLD.origin_kind;
        NEW.origin_lesson_id := OLD.origin_lesson_id;
        NEW.origin_video_seconds := OLD.origin_video_seconds;
        NEW.origin_question_id := OLD.origin_question_id;
    ELSE
        -- Notes are written in the notebook, except the team's notes from a question.
        IF NOT (team AND NEW.origin_kind = 'question') THEN
            NEW.origin_kind := 'notebook';
            NEW.origin_question_id := NULL;
        END IF;
        NEW.origin_lesson_id := NULL;
        NEW.origin_video_seconds := NULL;
        NEW.created_at := now();
        NEW.revision := 1;
        NEW.deleted_at := NULL;
        NEW.deleted_batch := NULL;
    END IF;
    -- Same clean-up as cleanTitle() in src/lib/notive/doc.ts.
    NEW.title := btrim(regexp_replace(coalesce(NEW.title, ''), '[\x01-\x1f\x7f]+', ' ', 'g'));

    content_changed := TG_OP = 'INSERT'
        OR NEW.title IS DISTINCT FROM OLD.title
        OR NEW.content IS DISTINCT FROM OLD.content;
    meta_changed := content_changed
        OR NEW.folder_id IS DISTINCT FROM OLD.folder_id
        OR NEW.position IS DISTINCT FROM OLD.position
        OR NEW.pinned IS DISTINCT FROM OLD.pinned;

    acc := public.notive_access(NEW.user_id);
    -- Read-only. Moving to the bin and back is allowed, and a page whose
    -- folder is gone may move to the top level.
    IF acc = 'lapsed' AND meta_changed AND NOT (
        TG_OP = 'UPDATE' AND NOT content_changed AND NEW.folder_id IS NULL
        AND NEW.position IS NOT DISTINCT FROM OLD.position AND NEW.pinned IS NOT DISTINCT FROM OLD.pinned
    ) THEN
        RAISE EXCEPTION 'NOTIVE_READ_ONLY';
    END IF;

    IF TG_OP = 'INSERT' THEN
        -- One student's inserts one at a time, so two tabs can't both add page 30.
        PERFORM pg_advisory_xact_lock(hashtext('notive-pages:' || NEW.user_id::text));
        IF (SELECT count(*) FROM public.notive_pages WHERE user_id = NEW.user_id)
           >= public.notive_limit(CASE WHEN acc = 'paid' THEN 'paid_pages' ELSE 'free_pages' END) THEN
            RAISE EXCEPTION 'NOTIVE_PAGE_LIMIT';
        END IF;
    END IF;

    IF NEW.folder_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.folder_id IS DISTINCT FROM OLD.folder_id) THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.notive_folders f
            WHERE f.id = NEW.folder_id AND f.user_id = NEW.user_id AND f.deleted_at IS NULL
        ) THEN
            RAISE EXCEPTION 'NOTIVE_NO_FOLDER';
        END IF;
    END IF;

    IF content_changed THEN
        IF char_length(NEW.title) > public.notive_limit('title') THEN
            RAISE EXCEPTION 'NOTIVE_TITLE_TOO_LONG';
        END IF;
        problem := public.notive_doc_problem(NEW.content);
        IF problem IS NOT NULL THEN
            RAISE EXCEPTION 'NOTIVE_BAD_CONTENT: %', problem;
        END IF;
        IF octet_length(NEW.content::text) > public.notive_limit(CASE WHEN acc = 'paid' THEN 'paid_bytes' ELSE 'free_bytes' END) THEN
            RAISE EXCEPTION 'NOTIVE_TOO_BIG';
        END IF;
        body := public.notive_doc_text(NEW.content);
        cnt := char_length(NEW.title) + char_length(body);
        -- A page already over the limit may still get shorter. The team's
        -- notes may go past the free limit.
        IF cnt > public.notive_limit(CASE WHEN acc = 'paid' THEN 'paid_chars' ELSE 'free_chars' END)
           AND (TG_OP = 'INSERT' OR cnt > OLD.char_count)
           AND NOT (team AND acc = 'free') THEN
            RAISE EXCEPTION 'NOTIVE_TOO_LONG';
        END IF;
        NEW.search_text := body;
        NEW.char_count := cnt;
        NEW.updated_at := now();
        IF TG_OP = 'UPDATE' THEN
            NEW.revision := OLD.revision + 1;
        END IF;
        -- Remember that this account had paid Notive (see the header).
        IF acc = 'paid' THEN
            INSERT INTO public.notive_accounts AS a (user_id, paid_seen_at) VALUES (NEW.user_id, now())
            ON CONFLICT (user_id) DO UPDATE SET paid_seen_at = now()
            WHERE a.paid_seen_at IS NULL OR a.paid_seen_at < now() - interval '1 day';
        END IF;
    ELSE
        NEW.search_text := OLD.search_text;
        NEW.char_count := OLD.char_count;
        NEW.updated_at := OLD.updated_at;
        NEW.revision := OLD.revision;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;


-- ===== Helpers (internal) =====
CREATE OR REPLACE FUNCTION public.question_notes_free_limit()
RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT 3';

-- The Notive subject folder for a question subject's name, or null.
CREATE OR REPLACE FUNCTION public.notive_subject_for(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE
        WHEN p_name ~* '^\s*bio' THEN 'biology'
        WHEN p_name ~* '^\s*chem' THEN 'chemistry'
        WHEN p_name ~* '^\s*phys' THEN 'physics'
        WHEN p_name ~* '^\s*math' THEN 'math'
        WHEN p_name ~* 'logic|problem solving|reasoning' THEN 'logic'
        WHEN p_name ~* 'general|knowledge|culture|reading' THEN 'general_knowledge'
    END;
$$;

-- The team's text (the same markup as questions and flashcards: **bold**,
-- *italic*, ^{sup}, _{sub}, $math$, $$math$$) as Notive paragraphs, one
-- per line. Equations become inline equations.
CREATE OR REPLACE FUNCTION public.notive_markup_paragraphs(p_text text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
    pat constant text := '(\$\$[^$]+\$\$|\$[^$]+\$|\*\*[^*]+\*\*|\*[^*]+\*|\^\{[^}]+\}|_\{[^}]+\})';
    line text;
    parts text[];
    toks text[];
    tok text;
    i int;
    inl jsonb;
    out jsonb := '[]'::jsonb;
BEGIN
    FOREACH line IN ARRAY regexp_split_to_array(replace(coalesce(p_text, ''), E'\r', ''), E'\n') LOOP
        line := btrim(line);
        CONTINUE WHEN line = '';
        parts := regexp_split_to_array(line, pat);
        SELECT coalesce(array_agg(m[1] ORDER BY n), '{}') INTO toks
        FROM regexp_matches(line, pat, 'g') WITH ORDINALITY AS r(m, n);
        inl := '[]'::jsonb;
        FOR i IN 1 .. coalesce(array_length(parts, 1), 0) LOOP
            IF parts[i] <> '' THEN
                inl := inl || jsonb_build_array(jsonb_build_object('type', 'text', 'text', parts[i]));
            END IF;
            IF i <= coalesce(array_length(toks, 1), 0) THEN
                tok := toks[i];
                IF tok LIKE '$$%' THEN
                    inl := inl || jsonb_build_array(jsonb_build_object('type', 'inlineMath', 'attrs', jsonb_build_object('latex', substr(tok, 3, length(tok) - 4))));
                ELSIF tok LIKE '$%' THEN
                    inl := inl || jsonb_build_array(jsonb_build_object('type', 'inlineMath', 'attrs', jsonb_build_object('latex', substr(tok, 2, length(tok) - 2))));
                ELSIF tok LIKE '**%' THEN
                    inl := inl || jsonb_build_array(jsonb_build_object('type', 'text', 'text', substr(tok, 3, length(tok) - 4), 'marks', '[{"type":"bold"}]'::jsonb));
                ELSIF tok LIKE '*%' THEN
                    inl := inl || jsonb_build_array(jsonb_build_object('type', 'text', 'text', substr(tok, 2, length(tok) - 2), 'marks', '[{"type":"italic"}]'::jsonb));
                ELSIF tok LIKE '^%' THEN
                    inl := inl || jsonb_build_array(jsonb_build_object('type', 'text', 'text', substr(tok, 3, length(tok) - 3), 'marks', '[{"type":"superscript"}]'::jsonb));
                ELSE
                    inl := inl || jsonb_build_array(jsonb_build_object('type', 'text', 'text', substr(tok, 3, length(tok) - 3), 'marks', '[{"type":"subscript"}]'::jsonb));
                END IF;
            END IF;
        END LOOP;
        IF jsonb_array_length(inl) > 0 THEN
            out := out || jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content', inl));
        END IF;
    END LOOP;
    IF jsonb_array_length(out) = 0 THEN
        out := '[{"type":"paragraph"}]'::jsonb;
    END IF;
    RETURN out;
END;
$fn$;

-- A page's blocks without its trailing empty lines.
CREATE OR REPLACE FUNCTION public.notive_trim_blocks(p_blocks jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    b jsonb := coalesce(p_blocks, '[]'::jsonb);
BEGIN
    WHILE jsonb_array_length(b) > 0
          AND b->-1->>'type' = 'paragraph'
          AND coalesce(jsonb_array_length(b->-1->'content'), 0) = 0 LOOP
        b := b - (-1);
    END LOOP;
    RETURN b;
END;
$$;


-- ===== 4. What the review calls =====
-- The student's allowance, and for each question from their handed-in
-- tests whether it has an explanation (never its text), and the page it's
-- on if they already added it.
CREATE OR REPLACE FUNCTION public.question_notes_status(p_question_ids text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT jsonb_build_object(
        'access', public.notive_access(auth.uid()),
        'used', coalesce((SELECT question_notes_used FROM public.notive_accounts WHERE user_id = auth.uid()), 0),
        'limit', public.question_notes_free_limit(),
        'questions', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'question_id', q.id,
                'prepared', l.note_id IS NOT NULL,
                'page_id', pg.id,
                'page_title', pg.title
            ))
            FROM (SELECT DISTINCT unnest(p_question_ids[1:200]) AS id) x
            JOIN public.questions q ON q.id = x.id
            LEFT JOIN public.question_prepared_notes l ON l.question_id = q.id
            LEFT JOIN public.notive_question_notes s ON s.user_id = auth.uid() AND s.note_id = l.note_id
            LEFT JOIN public.notive_pages pg ON pg.id = s.page_id AND pg.deleted_at IS NULL
            WHERE public.has_answered_question(auth.uid(), q.id)
        ), '[]'::jsonb)
    )
    WHERE auth.uid() IS NOT NULL;
$$;

-- Adds the question's explanation to the student's notebook and returns
-- it with the page it went to. Refusals: NOTE_NOT_ALLOWED (not a question
-- from their handed-in tests, or no access), NOTE_NONE (no explanation),
-- NOTE_LOCKED (free adds used up), NOTIVE_READ_ONLY, NOTIVE_PAGE_LIMIT.
CREATE OR REPLACE FUNCTION public.add_question_note(p_question_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    uid uuid := auth.uid();
    v_q public.questions%ROWTYPE;
    v_note public.prepared_notes%ROWTYPE;
    v_have public.notive_question_notes%ROWTYPE;
    v_page public.notive_pages%ROWTYPE;
    v_acc text;
    v_used int;
    v_subject_name text;
    v_topic text;
    v_code text;
    v_folder uuid;
    v_folder_name text;
    v_key text;
    v_callout jsonb;
    v_created boolean := false;
    v_before jsonb;
    made int;
BEGIN
    IF uid IS NULL THEN
        RAISE EXCEPTION 'Sign in to add notes.' USING ERRCODE = '28000';
    END IF;

    SELECT * INTO v_q FROM public.questions WHERE id = p_question_id;
    IF NOT FOUND
       OR NOT public.has_answered_question(uid, p_question_id)
       OR NOT public.can_see_question(uid, v_q.lesson_id, v_q.subject, v_q.source) THEN
        RAISE EXCEPTION 'NOTE_NOT_ALLOWED' USING ERRCODE = '42501';
    END IF;

    SELECT n.* INTO v_note
    FROM public.question_prepared_notes l JOIN public.prepared_notes n ON n.id = l.note_id
    WHERE l.question_id = p_question_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOTE_NONE' USING ERRCODE = 'P0002';
    END IF;

    -- One student's adds one at a time (the same lock as new pages).
    PERFORM pg_advisory_xact_lock(hashtext('notive-pages:' || uid::text));

    -- Already in their notebook (on a page that isn't in the bin).
    SELECT s.* INTO v_have FROM public.notive_question_notes s
    JOIN public.notive_pages pg ON pg.id = s.page_id AND pg.deleted_at IS NULL
    WHERE s.user_id = uid AND s.note_id = v_note.id;
    IF FOUND THEN
        SELECT * INTO v_page FROM public.notive_pages WHERE id = v_have.page_id;
        RETURN jsonb_build_object(
            'added', false, 'page_id', v_page.id, 'page_title', v_page.title,
            'folder', (SELECT name FROM public.notive_folders WHERE id = v_page.folder_id),
            'body', v_note.body,
            'access', public.notive_access(uid),
            'used', coalesce((SELECT question_notes_used FROM public.notive_accounts WHERE user_id = uid), 0),
            'limit', public.question_notes_free_limit());
    END IF;

    v_acc := public.notive_access(uid);
    IF v_acc = 'lapsed' THEN
        RAISE EXCEPTION 'NOTIVE_READ_ONLY';
    END IF;

    -- The notebook, with its six subject folders, as if opened for the first time.
    INSERT INTO public.notive_accounts (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
    GET DIAGNOSTICS made = ROW_COUNT;
    IF made = 1 AND NOT EXISTS (SELECT 1 FROM public.notive_folders WHERE user_id = uid) THEN
        INSERT INTO public.notive_folders (user_id, name, subject, position)
        VALUES (uid, 'Biology', 'biology', 1),
               (uid, 'Chemistry', 'chemistry', 2),
               (uid, 'Physics', 'physics', 3),
               (uid, 'Math', 'math', 4),
               (uid, 'Logic', 'logic', 5),
               (uid, 'General Knowledge', 'general_knowledge', 6);
    END IF;

    SELECT question_notes_used INTO v_used FROM public.notive_accounts WHERE user_id = uid FOR UPDATE;
    IF v_acc = 'free' AND v_used >= public.question_notes_free_limit() THEN
        RAISE EXCEPTION 'NOTE_LOCKED' USING ERRCODE = '42501';
    END IF;

    -- Where it goes: the subject's folder, then the topic's page.
    SELECT s.name, t.name INTO v_subject_name, v_topic
    FROM public.question_topics t JOIN public.question_subjects s ON s.id = t.subject_id
    WHERE t.id = v_q.topic_id;
    v_topic := coalesce(nullif(btrim(v_topic), ''), 'Other');
    v_code := public.notive_subject_for(v_subject_name);
    v_key := lower(v_topic);

    IF v_code IS NOT NULL THEN
        SELECT id, name INTO v_folder, v_folder_name FROM public.notive_folders
        WHERE user_id = uid AND subject = v_code AND parent_id IS NULL AND deleted_at IS NULL
        ORDER BY created_at LIMIT 1;
        IF v_folder IS NULL THEN  -- deleted by the student: made again
            v_folder_name := CASE v_code
                WHEN 'biology' THEN 'Biology' WHEN 'chemistry' THEN 'Chemistry' WHEN 'physics' THEN 'Physics'
                WHEN 'math' THEN 'Math' WHEN 'logic' THEN 'Logic' ELSE 'General Knowledge' END;
            INSERT INTO public.notive_folders (user_id, name, subject, position)
            VALUES (uid, v_folder_name, v_code,
                    coalesce((SELECT max(position) FROM public.notive_folders WHERE user_id = uid AND parent_id IS NULL), 0) + 1)
            RETURNING id INTO v_folder;
        END IF;
    END IF;

    v_callout := jsonb_build_object(
        'type', 'callout', 'attrs', jsonb_build_object('variant', 'info'),
        'content', public.notive_markup_paragraphs(v_note.body));

    PERFORM set_config('notive.team_note', 'on', true);

    SELECT pg.* INTO v_page FROM public.notive_topic_pages tp
    JOIN public.notive_pages pg ON pg.id = tp.page_id AND pg.deleted_at IS NULL
    WHERE tp.user_id = uid AND tp.subject = coalesce(v_code, '') AND tp.topic_key = v_key;

    IF FOUND THEN
        v_before := v_page.content;
        UPDATE public.notive_pages
        SET content = jsonb_build_object('type', 'doc', 'content',
                public.notive_trim_blocks(content->'content') || jsonb_build_array(v_callout, '{"type":"paragraph"}'::jsonb))
        WHERE id = v_page.id
        RETURNING * INTO v_page;
    ELSE
        v_created := true;
        INSERT INTO public.notive_pages (user_id, folder_id, title, content, origin_kind, origin_question_id, position)
        VALUES (uid, v_folder, v_topic,
                jsonb_build_object('type', 'doc', 'content', jsonb_build_array(v_callout, '{"type":"paragraph"}'::jsonb)),
                'question', p_question_id,
                coalesce((SELECT max(position) FROM public.notive_pages WHERE user_id = uid AND folder_id IS NOT DISTINCT FROM v_folder), 0) + 1)
        RETURNING * INTO v_page;
        INSERT INTO public.notive_topic_pages (user_id, subject, topic_key, page_id)
        VALUES (uid, coalesce(v_code, ''), v_key, v_page.id)
        ON CONFLICT (user_id, subject, topic_key) DO UPDATE SET page_id = EXCLUDED.page_id;
    END IF;

    PERFORM set_config('notive.team_note', '', true);

    INSERT INTO public.notive_question_notes
        (user_id, note_id, question_id, page_id, page_created, before_content, after_revision)
    VALUES (uid, v_note.id, p_question_id, v_page.id, v_created, v_before, v_page.revision)
    ON CONFLICT (user_id, note_id) DO UPDATE SET
        question_id = EXCLUDED.question_id, page_id = EXCLUDED.page_id, added_at = now(),
        page_created = EXCLUDED.page_created, before_content = EXCLUDED.before_content,
        after_revision = EXCLUDED.after_revision;

    IF v_acc = 'free' THEN
        UPDATE public.notive_accounts SET question_notes_used = question_notes_used + 1
        WHERE user_id = uid RETURNING question_notes_used INTO v_used;
    END IF;

    RETURN jsonb_build_object(
        'added', true, 'page_id', v_page.id, 'page_title', v_page.title, 'folder', v_folder_name,
        'body', v_note.body, 'access', v_acc, 'used', v_used, 'limit', public.question_notes_free_limit());
END;
$$;

-- Takes the explanation out again, if the page hasn't changed since it was
-- added (NOTE_PAGE_CHANGED otherwise: the student removes it on the page).
-- A page made for it is deleted. The free add is not given back.
CREATE OR REPLACE FUNCTION public.undo_question_note(p_question_id text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    uid uuid := auth.uid();
    v_have public.notive_question_notes%ROWTYPE;
    v_rev int;
BEGIN
    SELECT s.* INTO v_have
    FROM public.question_prepared_notes l
    JOIN public.notive_question_notes s ON s.note_id = l.note_id AND s.user_id = uid
    WHERE l.question_id = p_question_id;
    IF NOT FOUND THEN
        RETURN;  -- nothing to undo
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('notive-pages:' || uid::text));
    SELECT revision INTO v_rev FROM public.notive_pages WHERE id = v_have.page_id AND user_id = uid AND deleted_at IS NULL;
    IF v_rev IS DISTINCT FROM v_have.after_revision THEN
        RAISE EXCEPTION 'NOTE_PAGE_CHANGED';
    END IF;
    IF v_have.page_created THEN
        DELETE FROM public.notive_pages WHERE id = v_have.page_id;  -- takes the two rows pointing at it too
    ELSE
        PERFORM set_config('notive.team_note', 'on', true);
        UPDATE public.notive_pages SET content = v_have.before_content WHERE id = v_have.page_id;
        PERFORM set_config('notive.team_note', '', true);
        DELETE FROM public.notive_question_notes WHERE user_id = uid AND note_id = v_have.note_id;
    END IF;
END;
$$;


-- ===== 5. Admin =====
CREATE OR REPLACE FUNCTION public.admin_question_notes()
RETURNS TABLE (question_id text, note_id uuid, body text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT coalesce(public.is_any_admin(), false) THEN
        RAISE EXCEPTION 'Admins only.' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT l.question_id, n.id, n.body
        FROM public.question_prepared_notes l JOIN public.prepared_notes n ON n.id = l.note_id
        ORDER BY l.question_id;
END;
$$;

-- An explanation with exactly this text, made if there's none.
CREATE OR REPLACE FUNCTION public.prepared_note_for(p_body text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_id uuid;
BEGIN
    SELECT id INTO v_id FROM public.prepared_notes
    WHERE md5(body) = md5(p_body) AND body = p_body ORDER BY created_at LIMIT 1;
    IF v_id IS NULL THEN
        INSERT INTO public.prepared_notes (body) VALUES (p_body) RETURNING id INTO v_id;
    END IF;
    RETURN v_id;
END;
$$;

-- Set one question's explanation from the question editor; empty = none.
-- Questions with the same text share it. Students who already added the
-- old text keep their copy.
CREATE OR REPLACE FUNCTION public.admin_set_question_note(p_question_id text, p_body text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_body text := btrim(coalesce(p_body, ''));
BEGIN
    IF NOT coalesce(public.is_any_admin(), false) THEN
        RAISE EXCEPTION 'Admins only.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.questions WHERE id = p_question_id) THEN
        RAISE EXCEPTION 'Save the question first.' USING ERRCODE = 'P0002';
    END IF;
    IF v_body = '' THEN
        DELETE FROM public.question_prepared_notes WHERE question_id = p_question_id;
        RETURN;
    END IF;
    IF char_length(v_body) > 300 THEN
        RAISE EXCEPTION 'The Notive explanation can be up to 300 characters.' USING ERRCODE = '22001';
    END IF;
    INSERT INTO public.question_prepared_notes (question_id, note_id)
    VALUES (p_question_id, public.prepared_note_for(v_body))
    ON CONFLICT (question_id) DO UPDATE SET note_id = EXCLUDED.note_id
    WHERE question_prepared_notes.note_id IS DISTINCT FROM EXCLUDED.note_id;
END;
$$;

-- Bulk import: [{question_id, body}, …]. Returns {notes, unknown}.
-- Importing the same file twice changes nothing.
CREATE OR REPLACE FUNCTION public.admin_import_question_notes(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_row record;
    v_done int := 0;
    v_unknown text[] := '{}';
    v_bad text;
BEGIN
    IF NOT coalesce(public.is_any_admin(), false) THEN
        RAISE EXCEPTION 'Admins only.' USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 5000 THEN
        RAISE EXCEPTION 'Send a list of up to 5,000 rows.' USING ERRCODE = '22023';
    END IF;
    SELECT btrim(x->>'question_id') INTO v_bad FROM jsonb_array_elements(p_rows) x
    WHERE coalesce(btrim(x->>'question_id'), '') = '' OR coalesce(btrim(x->>'body'), '') = ''
       OR char_length(btrim(x->>'body')) > 300
    LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'Row for question % needs an explanation of up to 300 characters.', coalesce(v_bad, '(no id)')
            USING ERRCODE = '22023';
    END IF;
    -- A question listed twice: the last row counts.
    FOR v_row IN
        SELECT DISTINCT ON (btrim(x->>'question_id')) btrim(x->>'question_id') AS qid, btrim(x->>'body') AS body
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(x, n)
        ORDER BY btrim(x->>'question_id'), n DESC
    LOOP
        IF NOT EXISTS (SELECT 1 FROM public.questions WHERE id = v_row.qid) THEN
            v_unknown := v_unknown || v_row.qid;
            CONTINUE;
        END IF;
        INSERT INTO public.question_prepared_notes (question_id, note_id)
        VALUES (v_row.qid, public.prepared_note_for(v_row.body))
        ON CONFLICT (question_id) DO UPDATE SET note_id = EXCLUDED.note_id
        WHERE question_prepared_notes.note_id IS DISTINCT FROM EXCLUDED.note_id;
        v_done := v_done + 1;
    END LOOP;
    RETURN jsonb_build_object('notes', v_done, 'unknown', to_jsonb(v_unknown));
END;
$$;


-- ===== Who can call what =====
REVOKE EXECUTE ON FUNCTION public.prepared_note_drop_orphan() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.question_notes_free_limit() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_subject_for(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_markup_paragraphs(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_trim_blocks(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prepared_note_for(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.question_notes_status(text[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_question_note(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.undo_question_note(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_question_notes() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_set_question_note(text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_import_question_notes(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.question_notes_status(text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_question_note(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.undo_question_note(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_question_notes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_question_note(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_import_question_notes(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Check: should list the 4 tables, the column and the 6 functions.
SELECT 'table' AS kind, table_name AS name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN ('prepared_notes', 'question_prepared_notes', 'notive_question_notes', 'notive_topic_pages')
UNION ALL
SELECT 'column', table_name || '.' || column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'notive_accounts' AND column_name = 'question_notes_used'
UNION ALL
SELECT 'function', routine_name FROM information_schema.routines
WHERE routine_schema = 'public' AND routine_name IN (
    'question_notes_status', 'add_question_note', 'undo_question_note',
    'admin_question_notes', 'admin_set_question_note', 'admin_import_question_notes')
ORDER BY 1, 2;
