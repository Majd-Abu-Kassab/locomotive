-- Flashcard from a question: in a test's review and in My Mistakes, one
-- click adds a card written by the Locomotive team to the student's
-- Memotive. The card holds only the point to remember: the question, its
-- options and its explanation are never copied into it.
--
-- Run in the Supabase SQL Editor AFTER schema-memotive.sql and
-- my-mistakes.sql. Safe to run more than once.
--
--   1. prepared_cards: the team's cards (front and back, up to 300
--      characters each). question_prepared_cards links questions to them;
--      several questions that test the same point can share one card.
--   2. memotive_notes.source_prepared_card_id: which prepared card a
--      student's card was added from (source_question_id already exists).
--   3. question_flashcards(): what the button says, for one or more questions.
--   4. add_question_flashcard(): adds the prepared card. The only way a
--      student ever gets a prepared card's text, and only for a question
--      they have had in a handed-in test and can still open. At most 60 an
--      hour per student.
--   5. flashcard_question_link(): the test to open for "See the question".
--   6. my_flashcard_sources(): subject and topic of each card's question,
--      for the Memotive PDF backup.
--   7. Admin: read, set and bulk-import prepared cards.
--
-- Prepared cards are in their own tables, not columns of questions, so they
-- are never part of the question data sent to the browser in a test or a
-- review.


-- ===== 1. Prepared cards =====
CREATE TABLE IF NOT EXISTS public.prepared_cards (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    front text NOT NULL CHECK (btrim(front) <> '' AND char_length(front) <= 300),
    back text NOT NULL CHECK (btrim(back) <> '' AND char_length(back) <= 300),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS prepared_cards_text_idx ON public.prepared_cards (md5(front || chr(1) || back));

CREATE TABLE IF NOT EXISTS public.question_prepared_cards (
    question_id text PRIMARY KEY REFERENCES public.questions(id) ON DELETE CASCADE,
    card_id uuid NOT NULL REFERENCES public.prepared_cards(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS question_prepared_cards_card_idx ON public.question_prepared_cards (card_id);

-- No policies: read and written only through the functions below.
ALTER TABLE public.prepared_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_prepared_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prepared_cards FROM anon, authenticated;
REVOKE ALL ON public.question_prepared_cards FROM anon, authenticated;

-- A card no question uses any more (its last question was deleted or moved
-- to another card) is removed. Students' copies are not affected.
CREATE OR REPLACE FUNCTION public.prepared_card_drop_orphan()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    DELETE FROM public.prepared_cards c
    WHERE c.id = OLD.card_id
      AND NOT EXISTS (SELECT 1 FROM public.question_prepared_cards l WHERE l.card_id = OLD.card_id);
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS prepared_card_drop_orphan ON public.question_prepared_cards;
CREATE TRIGGER prepared_card_drop_orphan
    AFTER DELETE OR UPDATE OF card_id ON public.question_prepared_cards
    FOR EACH ROW EXECUTE FUNCTION public.prepared_card_drop_orphan();

-- Each add, for the 60-an-hour limit. Kept for a day.
CREATE TABLE IF NOT EXISTS public.prepared_card_adds (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS prepared_card_adds_user_idx ON public.prepared_card_adds (user_id, at);
ALTER TABLE public.prepared_card_adds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prepared_card_adds FROM anon, authenticated;


-- ===== 2. Where a student's card came from =====
-- No foreign key: the student's card is theirs and outlives the prepared
-- card and the question (the "See the question" link is then hidden).
ALTER TABLE public.memotive_notes ADD COLUMN IF NOT EXISTS source_prepared_card_id uuid;
CREATE INDEX IF NOT EXISTS memotive_notes_user_prepared_idx
    ON public.memotive_notes (user_id, source_prepared_card_id) WHERE source_prepared_card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS memotive_notes_user_question_idx
    ON public.memotive_notes (user_id, source_question_id) WHERE source_question_id IS NOT NULL;


-- ===== Helpers (internal) =====
-- The student has had the question in a handed-in test. Answers are saved
-- only when a test is handed in, and only by the server (submit_test).
CREATE OR REPLACE FUNCTION public.has_answered_question(p_user uuid, p_question text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.test_answers a
        JOIN public.test_results r ON r.id = a.test_result_id
        WHERE r.user_id = p_user AND a.question_id = p_question
    );
$$;
REVOKE EXECUTE ON FUNCTION public.has_answered_question(uuid, text) FROM PUBLIC, anon, authenticated;

-- The subject a question's card is filed under in Memotive: the question's
-- subject (Biology, Chemistry…), or 'Other' if it has no topic.
CREATE OR REPLACE FUNCTION public.question_subject_name(p_topic_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT coalesce((
        SELECT s.name FROM public.question_topics t
        JOIN public.question_subjects s ON s.id = t.subject_id
        WHERE t.id = p_topic_id
    ), 'Other');
$$;
REVOKE EXECUTE ON FUNCTION public.question_subject_name(uuid) FROM PUBLIC, anon, authenticated;


-- ===== 3. What the button says =====
-- Per question: whether a prepared card exists (never its text), the
-- subject, and the student's card for it if they have one: the one added
-- from the prepared card (from this question or another sharing it), or,
-- for a question without a prepared card, one they wrote from it.
CREATE OR REPLACE FUNCTION public.question_flashcards(p_question_ids text[])
RETURNS TABLE (question_id text, prepared boolean, subject text, note_id uuid, note_question_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT q.id,
           l.card_id IS NOT NULL,
           public.question_subject_name(q.topic_id),
           n.id,
           n.source_question_id
    FROM (SELECT DISTINCT unnest(p_question_ids[1:200]) AS id) x
    JOIN public.questions q ON q.id = x.id
    LEFT JOIN public.question_prepared_cards l ON l.question_id = q.id
    LEFT JOIN LATERAL (
        SELECT n.id, n.source_question_id
        FROM public.memotive_notes n
        WHERE n.user_id = auth.uid()
          AND CASE WHEN l.card_id IS NOT NULL THEN n.source_prepared_card_id = l.card_id
                   ELSE n.source_question_id = q.id END
        ORDER BY n.created_at DESC
        LIMIT 1
    ) n ON true
    WHERE auth.uid() IS NOT NULL;
$$;


-- ===== 4. Add the prepared card =====
-- Creates the student's Memotive card in the subject matching the question
-- (made if they don't have it) and returns it. If they already have the
-- card, returns that one instead of adding it twice. Memotive's own free
-- limit applies (its trigger refuses with MEMOTIVE_LIMIT_REACHED).
CREATE OR REPLACE FUNCTION public.add_question_flashcard(p_question_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_user uuid := auth.uid();
    v_q public.questions%ROWTYPE;
    v_card public.prepared_cards%ROWTYPE;
    v_note public.memotive_notes%ROWTYPE;
    v_subject text;
    v_deck uuid;
    v_deck_created boolean := false;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in to add flashcards.' USING ERRCODE = '28000';
    END IF;

    -- One refusal for "no such question", "not in a handed-in test" and "no
    -- access", so trying ids tells nothing.
    SELECT * INTO v_q FROM public.questions WHERE id = p_question_id;
    IF NOT FOUND
       OR NOT public.has_answered_question(v_user, p_question_id)
       OR NOT public.can_see_question(v_user, v_q.lesson_id, v_q.subject, v_q.source) THEN
        RAISE EXCEPTION 'FLASHCARD_NOT_ALLOWED' USING ERRCODE = '42501';
    END IF;

    SELECT c.* INTO v_card
    FROM public.question_prepared_cards l
    JOIN public.prepared_cards c ON c.id = l.card_id
    WHERE l.question_id = p_question_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'FLASHCARD_NONE' USING ERRCODE = 'P0002';
    END IF;

    -- One student's adds go one at a time, so a double click can't add the
    -- card twice. The same lock as Memotive's free-limit check.
    PERFORM pg_advisory_xact_lock(hashtext('memotive:' || v_user::text));

    SELECT * INTO v_note FROM public.memotive_notes
    WHERE user_id = v_user AND source_prepared_card_id = v_card.id
    ORDER BY created_at DESC LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object(
            'note_id', v_note.id, 'note_question_id', v_note.source_question_id, 'deck_id', v_note.deck_id,
            'deck', (SELECT name FROM public.memotive_decks WHERE id = v_note.deck_id),
            'note_type', v_note.note_type, 'front', v_note.front, 'back', v_note.back,
            'added', false, 'deck_created', false);
    END IF;

    IF (SELECT count(*) FROM public.prepared_card_adds
        WHERE user_id = v_user AND at > now() - interval '1 hour') >= 60 THEN
        RAISE EXCEPTION 'FLASHCARD_RATE_LIMIT' USING ERRCODE = '54000';
    END IF;

    v_subject := public.question_subject_name(v_q.topic_id);
    SELECT id INTO v_deck FROM public.memotive_decks
    WHERE user_id = v_user AND lower(name) = lower(v_subject);
    IF v_deck IS NULL THEN
        INSERT INTO public.memotive_decks (user_id, name) VALUES (v_user, v_subject)
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_deck;
        IF v_deck IS NULL THEN  -- made in another tab a moment ago
            SELECT id INTO v_deck FROM public.memotive_decks
            WHERE user_id = v_user AND lower(name) = lower(v_subject);
        ELSE
            v_deck_created := true;
        END IF;
    END IF;

    INSERT INTO public.memotive_notes (user_id, deck_id, note_type, front, back, source_question_id, source_prepared_card_id)
    VALUES (v_user, v_deck, 'basic', v_card.front, v_card.back, p_question_id, v_card.id)
    RETURNING * INTO v_note;
    INSERT INTO public.memotive_cards (user_id, note_id, ord) VALUES (v_user, v_note.id, 0);

    INSERT INTO public.prepared_card_adds (user_id) VALUES (v_user);
    DELETE FROM public.prepared_card_adds WHERE user_id = v_user AND at < now() - interval '1 day';

    RETURN jsonb_build_object(
        'note_id', v_note.id, 'note_question_id', v_note.source_question_id, 'deck_id', v_deck,
        'deck', (SELECT name FROM public.memotive_decks WHERE id = v_deck),
        'note_type', v_note.note_type, 'front', v_note.front, 'back', v_note.back,
        'added', true, 'deck_created', v_deck_created);
END;
$$;


-- ===== 5. "See the question" =====
-- The student's latest handed-in test with this question, to open in
-- review. Null if they never had it, it was removed, or they no longer have
-- access to it (the link is then hidden).
CREATE OR REPLACE FUNCTION public.flashcard_question_link(p_question_id text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT r.id
    FROM public.test_answers a
    JOIN public.test_results r ON r.id = a.test_result_id
    JOIN public.questions q ON q.id = a.question_id
    WHERE r.user_id = auth.uid()
      AND a.question_id = p_question_id
      AND public.can_see_question(auth.uid(), q.lesson_id, q.subject, q.source)
    ORDER BY r.date DESC, r.id DESC
    LIMIT 1;
$$;


-- ===== 6. Memotive PDF backup =====
-- Subject and topic of the question each of the student's cards came from.
CREATE OR REPLACE FUNCTION public.my_flashcard_sources()
RETURNS TABLE (note_id uuid, subject text, topic text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT n.id, coalesce(s.name, 'Other'), t.name
    FROM public.memotive_notes n
    JOIN public.questions q ON q.id = n.source_question_id
    LEFT JOIN public.question_topics t ON t.id = q.topic_id
    LEFT JOIN public.question_subjects s ON s.id = t.subject_id
    WHERE n.user_id = auth.uid();
$$;


-- ===== 7. Admin =====
-- Every question that has a card, with the card (for the question editor,
-- the coverage report and the sheet to fill in).
CREATE OR REPLACE FUNCTION public.admin_question_cards()
RETURNS TABLE (question_id text, card_id uuid, front text, back text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT coalesce(public.is_any_admin(), false) THEN
        RAISE EXCEPTION 'Admins only.' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT l.question_id, c.id, c.front, c.back
        FROM public.question_prepared_cards l
        JOIN public.prepared_cards c ON c.id = l.card_id
        ORDER BY l.question_id;
END;
$$;

-- Set one question's card from the question editor:
--   p_same_as     another question's id: use that question's card.
--   empty front and back: the question has no card.
--   otherwise     the question's card gets this text. A card shared with
--                 other questions changes for all of them, unless
--                 p_separate: then this question gets its own card.
-- Students who already added the card keep their copy as it was.
CREATE OR REPLACE FUNCTION public.admin_set_question_card(
    p_question_id text, p_front text, p_back text,
    p_same_as text DEFAULT NULL, p_separate boolean DEFAULT false
)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_front text := btrim(coalesce(p_front, ''));
    v_back text := btrim(coalesce(p_back, ''));
    v_same text := nullif(btrim(coalesce(p_same_as, '')), '');
    v_card uuid;
    v_shared boolean;
BEGIN
    IF NOT coalesce(public.is_any_admin(), false) THEN
        RAISE EXCEPTION 'Admins only.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.questions WHERE id = p_question_id) THEN
        RAISE EXCEPTION 'Save the question first.' USING ERRCODE = 'P0002';
    END IF;

    IF v_same IS NOT NULL THEN
        IF v_same = p_question_id THEN
            RAISE EXCEPTION 'Pick another question to share a flashcard with.' USING ERRCODE = '22023';
        END IF;
        SELECT card_id INTO v_card FROM public.question_prepared_cards WHERE question_id = v_same;
        IF v_card IS NULL THEN
            RAISE EXCEPTION 'Question % has no flashcard to share.', v_same USING ERRCODE = 'P0002';
        END IF;
        INSERT INTO public.question_prepared_cards (question_id, card_id) VALUES (p_question_id, v_card)
        ON CONFLICT (question_id) DO UPDATE SET card_id = EXCLUDED.card_id;
        RETURN;
    END IF;

    IF v_front = '' AND v_back = '' THEN
        DELETE FROM public.question_prepared_cards WHERE question_id = p_question_id;
        RETURN;
    END IF;
    IF v_front = '' OR v_back = '' THEN
        RAISE EXCEPTION 'Fill in both the flashcard front and back, or leave both empty.' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_front) > 300 OR char_length(v_back) > 300 THEN
        RAISE EXCEPTION 'The flashcard front and back can each be up to 300 characters.' USING ERRCODE = '22001';
    END IF;

    SELECT card_id INTO v_card FROM public.question_prepared_cards WHERE question_id = p_question_id;
    v_shared := v_card IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.question_prepared_cards WHERE card_id = v_card AND question_id <> p_question_id);

    IF v_card IS NOT NULL AND NOT (v_shared AND p_separate) THEN
        UPDATE public.prepared_cards SET front = v_front, back = v_back, updated_at = now()
        WHERE id = v_card AND (front, back) IS DISTINCT FROM (v_front, v_back);
    ELSE
        INSERT INTO public.prepared_cards (front, back) VALUES (v_front, v_back) RETURNING id INTO v_card;
        INSERT INTO public.question_prepared_cards (question_id, card_id) VALUES (p_question_id, v_card)
        ON CONFLICT (question_id) DO UPDATE SET card_id = EXCLUDED.card_id;
    END IF;
END;
$$;

-- Bulk import: [{question_id, front, back}, …]. Each question gets a card
-- with that text. Rows with the same front and back share one card, and an
-- existing card with exactly that text is reused, so importing the same
-- file twice changes nothing. Cards of questions not in the file are left
-- alone, and so are other questions sharing a card that changes here.
-- Returns {cards: questions given a card, unknown: ids not found}.
CREATE OR REPLACE FUNCTION public.admin_import_question_cards(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_group record;
    v_card uuid;
    v_done int := 0;
    v_unknown text[];
    v_bad text;
BEGIN
    IF NOT coalesce(public.is_any_admin(), false) THEN
        RAISE EXCEPTION 'Admins only.' USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 5000 THEN
        RAISE EXCEPTION 'Send a list of up to 5,000 rows.' USING ERRCODE = '22023';
    END IF;

    CREATE TEMP TABLE IF NOT EXISTS pg_temp.card_import (n int, question_id text, front text, back text) ON COMMIT DROP;
    TRUNCATE pg_temp.card_import;
    INSERT INTO pg_temp.card_import
    SELECT e.n, btrim(e.x->>'question_id'), btrim(coalesce(e.x->>'front', '')), btrim(coalesce(e.x->>'back', ''))
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(x, n);

    SELECT question_id INTO v_bad FROM pg_temp.card_import
    WHERE coalesce(question_id, '') = '' OR front = '' OR back = ''
       OR char_length(front) > 300 OR char_length(back) > 300
    ORDER BY n LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'Row for question % needs a front and a back of up to 300 characters each.', coalesce(v_bad, '(no id)')
            USING ERRCODE = '22023';
    END IF;

    SELECT array_agg(DISTINCT i.question_id ORDER BY i.question_id) INTO v_unknown
    FROM pg_temp.card_import i
    WHERE NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.id = i.question_id);
    DELETE FROM pg_temp.card_import i WHERE NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.id = i.question_id);
    -- A question listed twice: the last row counts.
    DELETE FROM pg_temp.card_import i
    WHERE EXISTS (SELECT 1 FROM pg_temp.card_import j WHERE j.question_id = i.question_id AND j.n > i.n);

    FOR v_group IN SELECT DISTINCT front, back FROM pg_temp.card_import LOOP
        SELECT id INTO v_card FROM public.prepared_cards
        WHERE md5(front || chr(1) || back) = md5(v_group.front || chr(1) || v_group.back)
          AND front = v_group.front AND back = v_group.back
        ORDER BY created_at LIMIT 1;
        IF NOT FOUND THEN
            INSERT INTO public.prepared_cards (front, back) VALUES (v_group.front, v_group.back) RETURNING id INTO v_card;
        END IF;
        INSERT INTO public.question_prepared_cards (question_id, card_id)
        SELECT question_id, v_card FROM pg_temp.card_import
        WHERE front = v_group.front AND back = v_group.back
        ON CONFLICT (question_id) DO UPDATE SET card_id = EXCLUDED.card_id
        WHERE question_prepared_cards.card_id IS DISTINCT FROM EXCLUDED.card_id;
    END LOOP;

    SELECT count(*) INTO v_done FROM pg_temp.card_import;
    RETURN jsonb_build_object('cards', v_done, 'unknown', coalesce(to_jsonb(v_unknown), '[]'::jsonb));
END;
$$;


-- ===== Who can call what =====
REVOKE EXECUTE ON FUNCTION public.prepared_card_drop_orphan() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.question_flashcards(text[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_question_flashcard(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.flashcard_question_link(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_flashcard_sources() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_question_cards() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_set_question_card(text, text, text, text, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_import_question_cards(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.question_flashcards(text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_question_flashcard(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.flashcard_question_link(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_flashcard_sources() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_question_cards() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_question_card(text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_import_question_cards(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Check: should list the 3 tables, the new column and the 7 functions.
SELECT 'table' AS kind, table_name AS name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN ('prepared_cards', 'question_prepared_cards', 'prepared_card_adds')
UNION ALL
SELECT 'column', table_name || '.' || column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'memotive_notes' AND column_name = 'source_prepared_card_id'
UNION ALL
SELECT 'function', routine_name FROM information_schema.routines
WHERE routine_schema = 'public' AND routine_name IN (
    'question_flashcards', 'add_question_flashcard', 'flashcard_question_link', 'my_flashcard_sources',
    'admin_question_cards', 'admin_set_question_card', 'admin_import_question_cards')
ORDER BY 1, 2;
