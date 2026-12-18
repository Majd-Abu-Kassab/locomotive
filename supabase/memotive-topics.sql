-- Memotive topics: a level inside each subject (deck). In a test's review,
-- "Add to Memotive" now asks for a subject and then a topic before adding
-- the card, pre-filled with the question's own subject and topic.
--
-- Run in the Supabase SQL Editor AFTER schema-memotive.sql and
-- question-flashcards.sql, BEFORE deploying the code that uses it. Safe to
-- run more than once, and safe with the code that is live now (it only
-- adds things; the old "Add to Memotive" keeps working).
--
--   1. memotive_topics: the student's own topics, each inside one of their
--      subjects. Deleting a subject deletes its topics; deleting a topic
--      keeps its cards in the subject, with no topic.
--   2. memotive_notes.topic_id: the card's topic (or none). A card's topic
--      is always in the card's own subject; moving a card to another
--      subject without choosing a topic clears it.
--   3. question_card_topics(): the subject and topic of reviewed
--      questions, to pre-fill the picker.
--   4. add_question_flashcard_to(): adds the team-written card into the
--      subject and topic the student picked (made if they don't have
--      them). The old add_question_flashcard(question) now calls it with
--      the question's own subject and no topic.
--
-- If question-flashcards.sql is ever re-run, run this file again after it.


-- ===== 1. Topics =====
CREATE TABLE IF NOT EXISTS public.memotive_topics (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    deck_id uuid REFERENCES public.memotive_decks(id) ON DELETE CASCADE NOT NULL,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
    created_at timestamptz NOT NULL DEFAULT now(),
    -- For the cards' (topic_id, deck_id) foreign key below.
    UNIQUE (id, deck_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS memotive_topics_deck_name_idx
    ON public.memotive_topics (deck_id, lower(name));
CREATE INDEX IF NOT EXISTS memotive_topics_user_idx ON public.memotive_topics (user_id);

ALTER TABLE public.memotive_topics ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Own topics" ON public.memotive_topics;
CREATE POLICY "Own topics" ON public.memotive_topics FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (
        auth.uid() = user_id
        AND EXISTS (SELECT 1 FROM public.memotive_decks d WHERE d.id = deck_id AND d.user_id = auth.uid())
    );
GRANT SELECT, INSERT, UPDATE, DELETE ON public.memotive_topics TO authenticated;
REVOKE ALL ON public.memotive_topics FROM anon;


-- ===== 2. A card's topic =====
ALTER TABLE public.memotive_notes ADD COLUMN IF NOT EXISTS topic_id uuid;
CREATE INDEX IF NOT EXISTS memotive_notes_topic_idx ON public.memotive_notes (topic_id) WHERE topic_id IS NOT NULL;

-- The topic must be in the card's own subject (and so belong to the same
-- student). Deleting the topic clears it on its cards.
DO $fk$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'memotive_notes_topic_fkey' AND conrelid = 'public.memotive_notes'::regclass
    ) THEN
        ALTER TABLE public.memotive_notes
            ADD CONSTRAINT memotive_notes_topic_fkey
            FOREIGN KEY (topic_id, deck_id) REFERENCES public.memotive_topics (id, deck_id)
            ON DELETE SET NULL (topic_id);
    END IF;
END
$fk$;

-- A card moved to another subject without a new topic loses its old one,
-- instead of the move being refused.
CREATE OR REPLACE FUNCTION public.memotive_note_topic_follows_deck()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.deck_id IS DISTINCT FROM OLD.deck_id AND NEW.topic_id IS NOT DISTINCT FROM OLD.topic_id THEN
        NEW.topic_id := NULL;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.memotive_note_topic_follows_deck() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_memotive_note_topic_follows_deck ON public.memotive_notes;
CREATE TRIGGER trg_memotive_note_topic_follows_deck
    BEFORE UPDATE OF deck_id ON public.memotive_notes
    FOR EACH ROW EXECUTE FUNCTION public.memotive_note_topic_follows_deck();


-- ===== 3. Subject and topic of reviewed questions =====
-- For questions the student has had in a handed-in test. Subject 'Other'
-- and no topic when the question isn't tagged.
CREATE OR REPLACE FUNCTION public.question_card_topics(p_question_ids text[])
RETURNS TABLE (question_id text, subject text, topic text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT q.id, coalesce(s.name, 'Other'), t.name
    FROM (SELECT DISTINCT unnest(p_question_ids[1:200]) AS id) x
    JOIN public.questions q ON q.id = x.id
    LEFT JOIN public.question_topics t ON t.id = q.topic_id
    LEFT JOIN public.question_subjects s ON s.id = t.subject_id
    WHERE auth.uid() IS NOT NULL
      AND public.has_answered_question(auth.uid(), q.id);
$$;


-- ===== 4. Add the team's card where the student chose =====
-- p_subject / p_topic are names. An empty subject means the question's own
-- subject; an empty topic means none. Subjects and topics are matched
-- case-insensitively and made if the student doesn't have them. If they
-- already have this card, it is returned where it is (not moved, not added
-- twice). Otherwise the same rules as before: only for a question from a
-- handed-in test they can still open, at most 60 adds an hour, and
-- Memotive's free limit (its trigger refuses with MEMOTIVE_LIMIT_REACHED).
CREATE OR REPLACE FUNCTION public.add_question_flashcard_to(p_question_id text, p_subject text, p_topic text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_user uuid := auth.uid();
    v_q public.questions%ROWTYPE;
    v_card public.prepared_cards%ROWTYPE;
    v_note public.memotive_notes%ROWTYPE;
    v_subject text := btrim(coalesce(p_subject, ''));
    v_topic text := btrim(coalesce(p_topic, ''));
    v_deck uuid;
    v_deck_created boolean := false;
    v_topic_id uuid;
    v_topic_created boolean := false;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in to add flashcards.' USING ERRCODE = '28000';
    END IF;
    IF char_length(v_subject) > 80 OR char_length(v_topic) > 80 THEN
        RAISE EXCEPTION 'FLASHCARD_NAME_TOO_LONG' USING ERRCODE = '22001';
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
            'note_id', v_note.id, 'note_question_id', v_note.source_question_id,
            'deck_id', v_note.deck_id,
            'deck', (SELECT name FROM public.memotive_decks WHERE id = v_note.deck_id),
            'topic_id', v_note.topic_id,
            'topic', (SELECT name FROM public.memotive_topics WHERE id = v_note.topic_id),
            'note_type', v_note.note_type, 'front', v_note.front, 'back', v_note.back,
            'added', false, 'deck_created', false, 'topic_created', false);
    END IF;

    IF (SELECT count(*) FROM public.prepared_card_adds
        WHERE user_id = v_user AND at > now() - interval '1 hour') >= 60 THEN
        RAISE EXCEPTION 'FLASHCARD_RATE_LIMIT' USING ERRCODE = '54000';
    END IF;

    IF v_subject = '' THEN
        v_subject := public.question_subject_name(v_q.topic_id);
    END IF;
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

    IF v_topic <> '' THEN
        SELECT id INTO v_topic_id FROM public.memotive_topics
        WHERE deck_id = v_deck AND lower(name) = lower(v_topic);
        IF v_topic_id IS NULL THEN
            INSERT INTO public.memotive_topics (user_id, deck_id, name) VALUES (v_user, v_deck, v_topic)
            ON CONFLICT DO NOTHING
            RETURNING id INTO v_topic_id;
            IF v_topic_id IS NULL THEN
                SELECT id INTO v_topic_id FROM public.memotive_topics
                WHERE deck_id = v_deck AND lower(name) = lower(v_topic);
            ELSE
                v_topic_created := true;
            END IF;
        END IF;
    END IF;

    INSERT INTO public.memotive_notes
        (user_id, deck_id, topic_id, note_type, front, back, source_question_id, source_prepared_card_id)
    VALUES (v_user, v_deck, v_topic_id, 'basic', v_card.front, v_card.back, p_question_id, v_card.id)
    RETURNING * INTO v_note;
    INSERT INTO public.memotive_cards (user_id, note_id, ord) VALUES (v_user, v_note.id, 0);

    INSERT INTO public.prepared_card_adds (user_id) VALUES (v_user);
    DELETE FROM public.prepared_card_adds WHERE user_id = v_user AND at < now() - interval '1 day';

    RETURN jsonb_build_object(
        'note_id', v_note.id, 'note_question_id', v_note.source_question_id,
        'deck_id', v_deck,
        'deck', (SELECT name FROM public.memotive_decks WHERE id = v_deck),
        'topic_id', v_topic_id,
        'topic', (SELECT name FROM public.memotive_topics WHERE id = v_topic_id),
        'note_type', v_note.note_type, 'front', v_note.front, 'back', v_note.back,
        'added', true, 'deck_created', v_deck_created, 'topic_created', v_topic_created);
END;
$$;

-- The one-click version the code live before this file still calls: the
-- question's own subject, no topic.
CREATE OR REPLACE FUNCTION public.add_question_flashcard(p_question_id text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.add_question_flashcard_to(p_question_id, NULL, NULL);
$$;


-- ===== Who can call what =====
REVOKE EXECUTE ON FUNCTION public.question_card_topics(text[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_question_flashcard_to(text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_question_flashcard(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.question_card_topics(text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_question_flashcard_to(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_question_flashcard(text) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Check: should list the table, the column, the constraint and the 2 new functions.
SELECT 'table' AS kind, table_name AS name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'memotive_topics'
UNION ALL
SELECT 'column', table_name || '.' || column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'memotive_notes' AND column_name = 'topic_id'
UNION ALL
SELECT 'constraint', conname FROM pg_constraint WHERE conname = 'memotive_notes_topic_fkey'
UNION ALL
SELECT 'function', routine_name FROM information_schema.routines
WHERE routine_schema = 'public' AND routine_name IN ('question_card_topics', 'add_question_flashcard_to')
ORDER BY 1, 2;
