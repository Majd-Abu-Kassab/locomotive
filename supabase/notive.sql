-- ============================================
-- LOCOMOTIVE — Notive (personal notebook), Release 1
-- Run this ENTIRE file in the Supabase SQL Editor.
-- Safe to re-run.
-- ============================================
--
-- What a student gets:
--   folders (4 levels deep), pages written in the Tiptap editor, a bin kept
--   for 30 days, page history kept for 24 hours, search.
--
-- Access (decided by the client, Dec 2026):
--   paid   = an active or free_grant row in student_section_access for a
--            course part ticked "Includes Notive", or a staff account.
--            Hidden ceilings: 200,000 characters a page, 10,000 pages,
--            500 folders.
--   free   = everyone else: 300 characters a page and 30 pages (pages in
--            the bin count), 500 folders.
--   lapsed = had paid Notive and lost it. The whole notebook is read-only:
--            the student can read, search, export, delete and restore from
--            the bin, but not add or edit, even within the free limits.
--            "Had paid" is remembered in notive_accounts.paid_seen_at, set
--            when a page is saved while paid.
--
-- The page writes go through the RPCs below; students have no direct
-- INSERT/UPDATE/DELETE on these tables. The triggers enforce every limit
-- again, so a bug in an RPC can't let a write through either.
--
-- How characters are counted (the same code is in src/lib/notive/doc.ts;
-- change both together): the title, plus the body's text, where
--   * each equation counts its full LaTeX,
--   * a line break inside a paragraph counts 1,
--   * each block after the first (paragraph, heading, list or checklist
--     line, table cell line, collapsible title, block equation, divider)
--     counts 1 for the line break before it,
--   * formatting counts nothing.
-- Characters are Unicode code points.
--
-- Release 2 and 3 fit in without new page tables: the origin_* columns hold
-- the lesson (and video time) or question a note came from, and images will
-- be new node types in the same content.

-- ===== 1. Course parts can include Notive =====
ALTER TABLE public.course_sections
    ADD COLUMN IF NOT EXISTS includes_notive boolean NOT NULL DEFAULT false;

-- ===== 2. Tables =====
CREATE TABLE IF NOT EXISTS public.notive_accounts (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    welcomed_at timestamptz,
    -- Last time a page was saved while the account had paid Notive (kept
    -- fresh nightly while it still has it). Not null = once had paid Notive.
    paid_seen_at timestamptz,
    last_opened_at timestamptz,
    recent_page_ids uuid[] NOT NULL DEFAULT '{}',
    -- Display settings: page sort order, collapsed folders.
    prefs jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public.notive_folders (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    parent_id uuid REFERENCES public.notive_folders(id) ON DELETE SET NULL,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
    -- The starter folders' subject. Kept when the folder is renamed, so
    -- Release 2's notes from lessons and questions still find it.
    subject text CHECK (subject IN ('biology', 'chemistry', 'physics', 'math', 'logic', 'general_knowledge')),
    position double precision NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    -- Everything deleted together (a folder, its subfolders and pages)
    -- shares a batch, and is restored together.
    deleted_batch uuid
);
CREATE INDEX IF NOT EXISTS notive_folders_user_idx ON public.notive_folders (user_id, parent_id);
CREATE INDEX IF NOT EXISTS notive_folders_batch_idx ON public.notive_folders (user_id, deleted_batch) WHERE deleted_batch IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.notive_pages (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    -- Null = at the top of the notebook, outside any folder.
    folder_id uuid REFERENCES public.notive_folders(id) ON DELETE SET NULL,
    title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
    content jsonb NOT NULL DEFAULT '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb,
    -- Set by the trigger from content, never by the browser.
    search_text text NOT NULL DEFAULT '',
    char_count int NOT NULL DEFAULT 0,
    pinned boolean NOT NULL DEFAULT false,
    position double precision NOT NULL DEFAULT 0,
    -- Goes up by one with every change to the title or content; lets a
    -- device tell that another one saved the page.
    revision int NOT NULL DEFAULT 1,
    -- Where the note was written. Release 1 writes 'notebook' only.
    origin_kind text NOT NULL DEFAULT 'notebook' CHECK (origin_kind IN ('notebook', 'lesson', 'question')),
    origin_lesson_id text,
    origin_video_seconds int CHECK (origin_video_seconds >= 0),
    origin_question_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    deleted_batch uuid
);
CREATE INDEX IF NOT EXISTS notive_pages_user_folder_idx ON public.notive_pages (user_id, folder_id);
CREATE INDEX IF NOT EXISTS notive_pages_user_updated_idx ON public.notive_pages (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS notive_pages_batch_idx ON public.notive_pages (user_id, deleted_batch) WHERE deleted_batch IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.notive_page_versions (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    page_id uuid NOT NULL REFERENCES public.notive_pages(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    title text NOT NULL,
    content jsonb NOT NULL,
    char_count int NOT NULL,
    bytes int NOT NULL,
    -- When this version was saved, and when it was put in the history.
    saved_at timestamptz NOT NULL,
    taken_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notive_page_versions_page_idx ON public.notive_page_versions (page_id, taken_at DESC);
CREATE INDEX IF NOT EXISTS notive_page_versions_taken_idx ON public.notive_page_versions (taken_at);

-- Counts for the admin Notes tab: once per student, kind and day. Never text.
CREATE TABLE IF NOT EXISTS public.notive_events (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('opened', 'char_limit', 'page_limit')),
    day date NOT NULL DEFAULT current_date,
    PRIMARY KEY (user_id, kind, day)
);

-- ===== 3. Limits =====
CREATE OR REPLACE FUNCTION public.notive_limit(name text)
RETURNS int AS $$
    SELECT CASE name
        WHEN 'free_pages' THEN 30
        WHEN 'free_chars' THEN 300
        WHEN 'paid_pages' THEN 10000
        WHEN 'paid_chars' THEN 200000
        WHEN 'folders' THEN 500
        WHEN 'depth' THEN 4
        WHEN 'title' THEN 200
        WHEN 'latex' THEN 5000
        -- Size of the stored content, formatting included.
        WHEN 'free_bytes' THEN 100000
        WHEN 'paid_bytes' THEN 4000000
        -- Page history: per page, and how often a version is kept.
        WHEN 'versions_per_page' THEN 30
        WHEN 'version_bytes_per_page' THEN 8000000
        WHEN 'version_minutes' THEN 10
    END;
$$ LANGUAGE sql IMMUTABLE;

-- ===== 4. Reading a page's content =====
-- The body as plain text: what's counted and searched. Walks the nodes in
-- document order (jsonpath's .** is depth-first, children in order).
CREATE OR REPLACE FUNCTION public.notive_doc_text(doc jsonb)
RETURNS text AS $$
    WITH items AS (
        SELECT n, i, n->>'type' AS t
        FROM jsonb_path_query(doc, 'strict $.** ? (@.type == "text" || @.type == "inlineMath" || @.type == "hardBreak" || @.type == "paragraph" || @.type == "heading" || @.type == "detailsSummary" || @.type == "blockMath" || @.type == "horizontalRule")')
            WITH ORDINALITY AS q(n, i)
    ), first_block AS (
        SELECT min(i) AS i FROM items WHERE t NOT IN ('text', 'inlineMath', 'hardBreak')
    )
    SELECT coalesce(string_agg(
        CASE
            WHEN items.t = 'text' THEN coalesce(items.n->>'text', '')
            WHEN items.t = 'inlineMath' THEN coalesce(items.n->'attrs'->>'latex', '')
            WHEN items.t = 'hardBreak' THEN E'\n'
            ELSE (CASE WHEN items.i = first_block.i THEN '' ELSE E'\n' END)
                 || (CASE WHEN items.t = 'blockMath' THEN coalesce(items.n->'attrs'->>'latex', '') ELSE '' END)
        END, '' ORDER BY items.i), '')
    FROM items, first_block;
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;

-- Null when the content only uses what the editor allows, else the first
-- problem found. The browser cleans content before saving (same lists in
-- src/lib/notive/doc.ts), so a real student never sees this.
CREATE OR REPLACE FUNCTION public.notive_doc_problem(doc jsonb)
RETURNS text AS $$
DECLARE
    checks text[][] := ARRAY[
        ['node', 'lax $.**.content[*] ? (@.type() != "object" || !(@.type == "paragraph" || @.type == "text" || @.type == "heading" || @.type == "bulletList" || @.type == "orderedList" || @.type == "listItem" || @.type == "taskList" || @.type == "taskItem" || @.type == "blockquote" || @.type == "horizontalRule" || @.type == "hardBreak" || @.type == "table" || @.type == "tableRow" || @.type == "tableHeader" || @.type == "tableCell" || @.type == "details" || @.type == "detailsSummary" || @.type == "detailsContent" || @.type == "callout" || @.type == "inlineMath" || @.type == "blockMath"))'],
        ['text', 'lax $.**.content[*] ? (@.type == "text" && (!exists(@.text) || @.text.type() != "string"))'],
        ['mark', 'lax $.**.marks[*] ? (@.type() != "object" || !(@.type == "bold" || @.type == "italic" || @.type == "underline" || @.type == "strike" || @.type == "code" || @.type == "link" || @.type == "subscript" || @.type == "superscript" || @.type == "highlight" || @.type == "textStyle"))'],
        ['attr', 'lax $.**.attrs.* ? (@.type() == "object")'],
        ['heading', 'lax $.**.content[*] ? (@.type == "heading" && !(@.attrs.level == 1 || @.attrs.level == 2 || @.attrs.level == 3))'],
        ['align', 'lax $.**.attrs ? (exists(@.textAlign) && !(@.textAlign == null || @.textAlign == "left" || @.textAlign == "center" || @.textAlign == "right"))'],
        ['dir', 'lax $.**.attrs ? (exists(@.dir) && !(@.dir == null || @.dir == "ltr" || @.dir == "rtl" || @.dir == "auto"))'],
        ['indent', 'lax $.**.attrs ? (exists(@.indent) && !(@.indent == null || (@.indent.type() == "number" && @.indent >= 0 && @.indent <= 8)))'],
        ['callout', 'lax $.**.content[*] ? (@.type == "callout" && !(@.attrs.variant == "info" || @.attrs.variant == "tip" || @.attrs.variant == "warning" || @.attrs.variant == "important"))'],
        ['math', 'lax $.**.content[*] ? ((@.type == "inlineMath" || @.type == "blockMath") && (!exists(@.attrs.latex) || @.attrs.latex.type() != "string"))'],
        ['list', 'lax $.**.content[*] ? (@.type == "orderedList" && exists(@.attrs.type) && !(@.attrs.type == null || @.attrs.type == "1" || @.attrs.type == "a" || @.attrs.type == "A" || @.attrs.type == "i" || @.attrs.type == "I"))'],
        ['start', 'lax $.**.content[*] ? (@.type == "orderedList" && exists(@.attrs.start) && !(@.attrs.start.type() == "number" && @.attrs.start >= 0 && @.attrs.start <= 100000))'],
        ['check', 'lax $.**.content[*] ? ((@.type == "taskItem" || @.type == "details") && exists(@.attrs.checked) && @.attrs.checked.type() != "boolean")'],
        ['span', 'lax $.**.attrs ? ((exists(@.colspan) && !(@.colspan.type() == "number" && @.colspan >= 1 && @.colspan <= 50)) || (exists(@.rowspan) && !(@.rowspan.type() == "number" && @.rowspan >= 1 && @.rowspan <= 500)))'],
        ['width', 'lax $.**.attrs.colwidth[*] ? (@.type() != "number" && @.type() != "null")'],
        ['link', 'lax $.**.marks[*] ? (@.type == "link" && !(@.attrs.href like_regex "^(https?://|mailto:)" flag "i" || @.attrs.href like_regex "^/notive[?]page=[0-9a-f-]{36}$"))'],
        ['linkclass', 'lax $.**.marks[*] ? (@.type == "link" && exists(@.attrs.class) && @.attrs.class != null)'],
        ['color', 'lax $.**.marks[*] ? (@.type == "textStyle" && exists(@.attrs.color) && !(@.attrs.color == null || @.attrs.color == "var(--nv-text-red)" || @.attrs.color == "var(--nv-text-orange)" || @.attrs.color == "var(--nv-text-green)" || @.attrs.color == "var(--nv-text-blue)" || @.attrs.color == "var(--nv-text-purple)" || @.attrs.color == "var(--nv-text-gray)"))'],
        ['font', 'lax $.**.marks[*] ? (@.type == "textStyle" && exists(@.attrs.fontFamily) && !(@.attrs.fontFamily == null || @.attrs.fontFamily == "var(--nv-font-serif)" || @.attrs.fontFamily == "var(--nv-font-mono)"))'],
        ['size', 'lax $.**.marks[*] ? (@.type == "textStyle" && exists(@.attrs.fontSize) && !(@.attrs.fontSize == null || @.attrs.fontSize == "var(--nv-size-small)" || @.attrs.fontSize == "var(--nv-size-large)"))'],
        ['highlight', 'lax $.**.marks[*] ? (@.type == "highlight" && exists(@.attrs.color) && !(@.attrs.color == null || @.attrs.color == "var(--nv-hl-yellow)" || @.attrs.color == "var(--nv-hl-green)" || @.attrs.color == "var(--nv-hl-blue)" || @.attrs.color == "var(--nv-hl-pink)" || @.attrs.color == "var(--nv-hl-orange)" || @.attrs.color == "var(--nv-hl-purple)"))']
    ];
    k int;
BEGIN
    IF doc IS NULL OR jsonb_typeof(doc) <> 'object' OR doc->>'type' IS DISTINCT FROM 'doc' THEN
        RETURN 'root';
    END IF;
    FOR k IN 1 .. array_length(checks, 1) LOOP
        IF jsonb_path_exists(doc, checks[k][2]::jsonpath) THEN
            RETURN checks[k][1];
        END IF;
    END LOOP;
    IF EXISTS (
        SELECT 1 FROM jsonb_path_query(doc, 'lax $.**.attrs ? (exists(@.latex)).latex') l
        WHERE char_length(l #>> '{}') > public.notive_limit('latex')
    ) THEN
        RETURN 'latex';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ===== 5. Access =====
-- Monthly subscriptions (subscriptions.sql) also give access. Until that file
-- has run, sub_covers is a stub that says no; it never replaces the real one.
DO $stub$
BEGIN
    IF to_regprocedure('public.sub_covers(uuid,text)') IS NULL THEN
        CREATE FUNCTION public.sub_covers(uid uuid, product text)
        RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
        REVOKE EXECUTE ON FUNCTION public.sub_covers(uuid, text) FROM PUBLIC, anon, authenticated;
    END IF;
END
$stub$;

CREATE OR REPLACE FUNCTION public.notive_has_paid(uid uuid)
RETURNS boolean AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.student_section_access ssa
        JOIN public.course_sections cs ON cs.id = ssa.section_id
        WHERE ssa.user_id = uid
          AND ssa.status IN ('active', 'free_grant')
          AND cs.includes_notive
    ) OR EXISTS (
        SELECT 1 FROM public.profiles WHERE id = uid AND admin_role IS NOT NULL
    ) OR public.sub_covers(uid, 'notive');
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- 'paid', 'free' or 'lapsed' (had paid Notive, doesn't now: read-only).
CREATE OR REPLACE FUNCTION public.notive_access(uid uuid)
RETURNS text AS $$
    SELECT CASE
        WHEN public.notive_has_paid(uid) THEN 'paid'
        WHEN EXISTS (SELECT 1 FROM public.notive_accounts a WHERE a.user_id = uid AND a.paid_seen_at IS NOT NULL) THEN 'lapsed'
        ELSE 'free'
    END;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- ===== 6. Folder tree helpers =====
-- 1 for a folder at the top of the notebook.
CREATE OR REPLACE FUNCTION public.notive_folder_level(fid uuid)
RETURNS int AS $$
    WITH RECURSIVE up(id, parent_id, n) AS (
        SELECT id, parent_id, 1 FROM public.notive_folders WHERE id = fid
        UNION ALL
        SELECT f.id, f.parent_id, up.n + 1
        FROM public.notive_folders f JOIN up ON f.id = up.parent_id
        WHERE up.n < 50
    )
    SELECT coalesce(max(n), 0) FROM up;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- Levels from this folder down: 1 = no subfolders. Counts live subfolders,
-- or with p_batch the ones in that bin batch.
CREATE OR REPLACE FUNCTION public.notive_folder_height(fid uuid, p_batch uuid DEFAULT NULL)
RETURNS int AS $$
    WITH RECURSIVE down(id, n) AS (
        SELECT fid, 1
        UNION ALL
        SELECT f.id, down.n + 1
        FROM public.notive_folders f JOIN down ON f.parent_id = down.id
        WHERE down.n < 50
          AND ((p_batch IS NULL AND f.deleted_at IS NULL) OR (p_batch IS NOT NULL AND f.deleted_batch = p_batch))
    )
    SELECT max(n) FROM down;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- ===== 7. Enforcement triggers =====
CREATE OR REPLACE FUNCTION public.notive_folders_guard()
RETURNS trigger AS $$
DECLARE
    acc text;
    changed boolean;
    parent_level int;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        NEW.id := OLD.id;
        NEW.user_id := OLD.user_id;
        NEW.created_at := OLD.created_at;
        NEW.subject := OLD.subject;
    ELSE
        NEW.created_at := now();
        NEW.updated_at := now();
    END IF;
    NEW.name := btrim(regexp_replace(coalesce(NEW.name, ''), '[\x01-\x1f\x7f]+', ' ', 'g'));
    IF char_length(NEW.name) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'NOTIVE_BAD_NAME';
    END IF;

    changed := TG_OP = 'INSERT'
        OR NEW.name IS DISTINCT FROM OLD.name
        OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
        OR NEW.position IS DISTINCT FROM OLD.position;

    acc := public.notive_access(NEW.user_id);
    -- Read-only. Coming out of the bin, or losing a parent that was
    -- emptied from the bin, may still move a folder to the top level.
    IF acc = 'lapsed' AND changed AND NOT (
        TG_OP = 'UPDATE' AND NEW.parent_id IS NULL
        AND NEW.name IS NOT DISTINCT FROM OLD.name AND NEW.position IS NOT DISTINCT FROM OLD.position
    ) THEN
        RAISE EXCEPTION 'NOTIVE_READ_ONLY';
    END IF;

    IF TG_OP = 'INSERT' THEN
        PERFORM pg_advisory_xact_lock(hashtext('notive-folders:' || NEW.user_id::text));
        IF (SELECT count(*) FROM public.notive_folders WHERE user_id = NEW.user_id) >= public.notive_limit('folders') THEN
            RAISE EXCEPTION 'NOTIVE_FOLDER_LIMIT';
        END IF;
    END IF;

    IF NEW.parent_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.notive_folders p
            WHERE p.id = NEW.parent_id AND p.user_id = NEW.user_id AND p.deleted_at IS NULL
        ) THEN
            RAISE EXCEPTION 'NOTIVE_NO_FOLDER';
        END IF;
        IF TG_OP = 'UPDATE' AND (NEW.parent_id = NEW.id OR EXISTS (
            WITH RECURSIVE down(id, n) AS (
                SELECT NEW.id, 0
                UNION ALL
                SELECT f.id, down.n + 1 FROM public.notive_folders f JOIN down ON f.parent_id = down.id WHERE down.n < 50
            )
            SELECT 1 FROM down WHERE id = NEW.parent_id
        )) THEN
            RAISE EXCEPTION 'NOTIVE_FOLDER_CYCLE';
        END IF;
        parent_level := public.notive_folder_level(NEW.parent_id);
        IF parent_level + (CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE public.notive_folder_height(NEW.id) END) > public.notive_limit('depth') THEN
            RAISE EXCEPTION 'NOTIVE_FOLDER_DEPTH';
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.name IS DISTINCT FROM OLD.name THEN
        NEW.updated_at := now();
    ELSIF TG_OP = 'UPDATE' THEN
        NEW.updated_at := OLD.updated_at;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_notive_folders_guard ON public.notive_folders;
CREATE TRIGGER trg_notive_folders_guard
    BEFORE INSERT OR UPDATE ON public.notive_folders
    FOR EACH ROW EXECUTE FUNCTION public.notive_folders_guard();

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

DROP TRIGGER IF EXISTS trg_notive_pages_guard ON public.notive_pages;
CREATE TRIGGER trg_notive_pages_guard
    BEFORE INSERT OR UPDATE ON public.notive_pages
    FOR EACH ROW EXECUTE FUNCTION public.notive_pages_guard();

-- Page history: the page as it was before an editing session, and then
-- every 10 minutes while editing goes on. Kept 24 hours (nightly job).
CREATE OR REPLACE FUNCTION public.notive_keep_version(p public.notive_pages)
RETURNS void AS $$
BEGIN
    IF p.char_count = 0 AND p.title = '' THEN
        RETURN; -- a new, empty page
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.notive_page_versions v
        WHERE v.page_id = p.id AND v.saved_at = p.updated_at AND v.content = p.content AND v.title = p.title
    ) THEN
        RETURN; -- already kept
    END IF;
    INSERT INTO public.notive_page_versions (page_id, user_id, title, content, char_count, bytes, saved_at)
    VALUES (p.id, p.user_id, p.title, p.content, p.char_count, octet_length(p.content::text), p.updated_at);

    -- Keep the newest versions within the per-page count and size.
    DELETE FROM public.notive_page_versions
    WHERE id IN (
        SELECT id FROM (
            SELECT id,
                   row_number() OVER w AS n,
                   sum(bytes) OVER w AS running
            FROM public.notive_page_versions
            WHERE page_id = p.id
            WINDOW w AS (ORDER BY taken_at DESC, id ROWS UNBOUNDED PRECEDING)
        ) ranked
        WHERE n > 1 AND (n > public.notive_limit('versions_per_page') OR running > public.notive_limit('version_bytes_per_page'))
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_pages_history()
RETURNS trigger AS $$
BEGIN
    IF (NEW.title IS DISTINCT FROM OLD.title OR NEW.content IS DISTINCT FROM OLD.content)
       AND NOT EXISTS (
           SELECT 1 FROM public.notive_page_versions v
           WHERE v.page_id = OLD.id
             AND v.taken_at > now() - make_interval(mins => public.notive_limit('version_minutes'))
       ) THEN
        PERFORM public.notive_keep_version(OLD);
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_notive_pages_history ON public.notive_pages;
CREATE TRIGGER trg_notive_pages_history
    AFTER UPDATE ON public.notive_pages
    FOR EACH ROW EXECUTE FUNCTION public.notive_pages_history();

-- ===== 8. Row Level Security: each student reads only their own notes =====
-- No staff policies: the team never browses notes. The admin Notes tab
-- reads counts and dates only, through the functions in section 10.
ALTER TABLE public.notive_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notive_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notive_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notive_page_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notive_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Own Notive account" ON public.notive_accounts;
CREATE POLICY "Own Notive account" ON public.notive_accounts FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Own Notive folders" ON public.notive_folders;
CREATE POLICY "Own Notive folders" ON public.notive_folders FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Own Notive pages" ON public.notive_pages;
CREATE POLICY "Own Notive pages" ON public.notive_pages FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Own Notive page versions" ON public.notive_page_versions;
CREATE POLICY "Own Notive page versions" ON public.notive_page_versions FOR SELECT USING (auth.uid() = user_id);

-- Reading only; every write goes through the functions below.
REVOKE ALL ON public.notive_accounts, public.notive_folders, public.notive_pages,
    public.notive_page_versions, public.notive_events FROM anon, authenticated;
GRANT SELECT ON public.notive_accounts, public.notive_folders, public.notive_pages,
    public.notive_page_versions TO authenticated;

-- ===== 9. What the notebook calls =====
CREATE OR REPLACE FUNCTION public.notive_me()
RETURNS uuid AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_SIGNED_OUT';
    END IF;
    RETURN auth.uid();
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_can_write(uid uuid)
RETURNS void AS $$
BEGIN
    IF public.notive_access(uid) = 'lapsed' THEN
        RAISE EXCEPTION 'NOTIVE_READ_ONLY';
    END IF;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_status_json(uid uuid)
RETURNS jsonb AS $$
    SELECT jsonb_build_object(
        'access', acc,
        'page_count', (SELECT count(*) FROM public.notive_pages WHERE user_id = uid),
        'folder_count', (SELECT count(*) FROM public.notive_folders WHERE user_id = uid),
        'limits', jsonb_build_object(
            'pages', public.notive_limit(CASE WHEN acc = 'paid' THEN 'paid_pages' ELSE 'free_pages' END),
            'chars', public.notive_limit(CASE WHEN acc = 'paid' THEN 'paid_chars' ELSE 'free_chars' END),
            'folders', public.notive_limit('folders'),
            'depth', public.notive_limit('depth'),
            'title', public.notive_limit('title'),
            'latex', public.notive_limit('latex'),
            'bytes', public.notive_limit(CASE WHEN acc = 'paid' THEN 'paid_bytes' ELSE 'free_bytes' END)
        ),
        'has_account', a.user_id IS NOT NULL,
        'welcomed', a.welcomed_at IS NOT NULL,
        'recent', coalesce(to_jsonb(a.recent_page_ids), '[]'::jsonb),
        'prefs', coalesce(a.prefs, '{}'::jsonb)
    )
    FROM (SELECT public.notive_access(uid) AS acc) x
    LEFT JOIN public.notive_accounts a ON a.user_id = uid;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- The caller's status, without side effects (the dashboard card).
CREATE OR REPLACE FUNCTION public.notive_status()
RETURNS jsonb AS $$
    SELECT public.notive_status_json(public.notive_me());
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- Opening the notebook: the first time, the account and the six subject
-- folders are made.
CREATE OR REPLACE FUNCTION public.notive_open()
RETURNS jsonb AS $$
DECLARE
    uid uuid := public.notive_me();
    made int;
BEGIN
    INSERT INTO public.notive_accounts (user_id) VALUES (uid) ON CONFLICT (user_id) DO NOTHING;
    GET DIAGNOSTICS made = ROW_COUNT;
    IF made = 1 AND public.notive_access(uid) <> 'lapsed'
       AND NOT EXISTS (SELECT 1 FROM public.notive_folders WHERE user_id = uid) THEN
        INSERT INTO public.notive_folders (user_id, name, subject, position)
        VALUES (uid, 'Biology', 'biology', 1),
               (uid, 'Chemistry', 'chemistry', 2),
               (uid, 'Physics', 'physics', 3),
               (uid, 'Math', 'math', 4),
               (uid, 'Logic', 'logic', 5),
               (uid, 'General Knowledge', 'general_knowledge', 6);
    END IF;
    UPDATE public.notive_accounts SET last_opened_at = now() WHERE user_id = uid;
    INSERT INTO public.notive_events (user_id, kind) VALUES (uid, 'opened') ON CONFLICT DO NOTHING;
    RETURN public.notive_status_json(uid);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_set_welcomed()
RETURNS void AS $$
    UPDATE public.notive_accounts SET welcomed_at = coalesce(welcomed_at, now()) WHERE user_id = public.notive_me();
$$ LANGUAGE sql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_set_prefs(p_prefs jsonb)
RETURNS void AS $$
BEGIN
    IF p_prefs IS NULL OR jsonb_typeof(p_prefs) <> 'object' OR octet_length(p_prefs::text) > 20000 THEN
        RAISE EXCEPTION 'NOTIVE_BAD_REQUEST';
    END IF;
    UPDATE public.notive_accounts SET prefs = p_prefs WHERE user_id = public.notive_me();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- The Recent list: the last 10 pages opened, newest first.
CREATE OR REPLACE FUNCTION public.notive_touch_recent(p_page uuid)
RETURNS void AS $$
DECLARE
    uid uuid := public.notive_me();
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.notive_pages WHERE id = p_page AND user_id = uid) THEN
        RETURN;
    END IF;
    UPDATE public.notive_accounts
    SET recent_page_ids = (array_prepend(p_page, array_remove(recent_page_ids, p_page)))[1:10]
    WHERE user_id = uid;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- A free limit was reached (for the admin counts).
CREATE OR REPLACE FUNCTION public.notive_log_limit(p_kind text)
RETURNS void AS $$
BEGIN
    IF p_kind NOT IN ('char_limit', 'page_limit') THEN
        RAISE EXCEPTION 'NOTIVE_BAD_REQUEST';
    END IF;
    INSERT INTO public.notive_events (user_id, kind) VALUES (public.notive_me(), p_kind) ON CONFLICT DO NOTHING;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Folders
DROP FUNCTION IF EXISTS public.notive_create_folder(uuid, text);
CREATE OR REPLACE FUNCTION public.notive_create_folder(p_parent uuid, p_name text)
RETURNS public.notive_folders AS $$
DECLARE
    uid uuid := public.notive_me();
    r public.notive_folders;
BEGIN
    PERFORM public.notive_can_write(uid);
    INSERT INTO public.notive_folders (user_id, parent_id, name, position)
    VALUES (uid, p_parent, p_name, coalesce((
        SELECT max(position) + 1 FROM public.notive_folders
        WHERE user_id = uid AND parent_id IS NOT DISTINCT FROM p_parent AND deleted_at IS NULL
    ), 1))
    RETURNING * INTO r;
    RETURN r;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP FUNCTION IF EXISTS public.notive_rename_folder(uuid, text);
CREATE OR REPLACE FUNCTION public.notive_rename_folder(p_id uuid, p_name text)
RETURNS public.notive_folders AS $$
DECLARE
    uid uuid := public.notive_me();
    r public.notive_folders;
BEGIN
    PERFORM public.notive_can_write(uid);
    UPDATE public.notive_folders SET name = p_name
    WHERE id = p_id AND user_id = uid AND deleted_at IS NULL
    RETURNING * INTO r;
    IF r.id IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    RETURN r;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Moves and reorders in one go: p_ids, in their new order, all end up in
-- p_parent (a folder for both kinds; null = the top of the notebook).
CREATE OR REPLACE FUNCTION public.notive_reorder(p_kind text, p_parent uuid, p_ids uuid[])
RETURNS void AS $$
DECLARE
    uid uuid := public.notive_me();
    n int;
BEGIN
    PERFORM public.notive_can_write(uid);
    IF p_ids IS NULL OR cardinality(p_ids) = 0 OR cardinality(p_ids) > 5000 THEN
        RAISE EXCEPTION 'NOTIVE_BAD_REQUEST';
    END IF;
    IF p_kind = 'folder' THEN
        UPDATE public.notive_folders f
        SET parent_id = p_parent, position = o.n
        FROM unnest(p_ids) WITH ORDINALITY AS o(id, n)
        WHERE f.id = o.id AND f.user_id = uid AND f.deleted_at IS NULL;
    ELSIF p_kind = 'page' THEN
        UPDATE public.notive_pages pg
        SET folder_id = p_parent, position = o.n
        FROM unnest(p_ids) WITH ORDINALITY AS o(id, n)
        WHERE pg.id = o.id AND pg.user_id = uid AND pg.deleted_at IS NULL;
    ELSE
        RAISE EXCEPTION 'NOTIVE_BAD_REQUEST';
    END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> cardinality(p_ids) THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Pages
DROP FUNCTION IF EXISTS public.notive_create_page(uuid, text);
CREATE OR REPLACE FUNCTION public.notive_create_page(p_folder uuid, p_title text DEFAULT '')
RETURNS public.notive_pages AS $$
DECLARE
    uid uuid := public.notive_me();
    r public.notive_pages;
BEGIN
    PERFORM public.notive_can_write(uid);
    INSERT INTO public.notive_pages (user_id, folder_id, title, position)
    VALUES (uid, p_folder, coalesce(p_title, ''), coalesce((
        SELECT max(position) + 1 FROM public.notive_pages
        WHERE user_id = uid AND folder_id IS NOT DISTINCT FROM p_folder AND deleted_at IS NULL
    ), 1))
    RETURNING * INTO r;
    RETURN r;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP FUNCTION IF EXISTS public.notive_duplicate_page(uuid);
CREATE OR REPLACE FUNCTION public.notive_duplicate_page(p_id uuid)
RETURNS public.notive_pages AS $$
DECLARE
    uid uuid := public.notive_me();
    src public.notive_pages;
    r public.notive_pages;
    new_title text;
BEGIN
    PERFORM public.notive_can_write(uid);
    SELECT * INTO src FROM public.notive_pages WHERE id = p_id AND user_id = uid AND deleted_at IS NULL;
    IF src.id IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    new_title := CASE WHEN src.title = '' THEN '' ELSE src.title || ' (copy)' END;
    -- Keep the copy within the limits: drop " (copy)" when it wouldn't fit.
    IF char_length(new_title) > public.notive_limit('title')
       OR src.char_count + (char_length(new_title) - char_length(src.title))
          > public.notive_limit(CASE WHEN public.notive_access(uid) = 'paid' THEN 'paid_chars' ELSE 'free_chars' END) THEN
        new_title := src.title;
    END IF;
    INSERT INTO public.notive_pages (user_id, folder_id, title, content, position)
    VALUES (uid, src.folder_id, new_title, src.content, src.position + 0.5)
    RETURNING * INTO r;
    RETURN r;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Autosave. Latest save wins; when another device saved since this one
-- loaded the page (base revision is behind), that version goes into the
-- page history first, so nothing is lost for 24 hours.
CREATE OR REPLACE FUNCTION public.notive_save_page(p_id uuid, p_title text, p_content jsonb, p_base_revision int)
RETURNS jsonb AS $$
DECLARE
    uid uuid := public.notive_me();
    cur public.notive_pages;
    r public.notive_pages;
    overwrote boolean := false;
BEGIN
    PERFORM public.notive_can_write(uid);
    SELECT * INTO cur FROM public.notive_pages
    WHERE id = p_id AND user_id = uid AND deleted_at IS NULL
    FOR UPDATE;
    IF cur.id IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    IF p_base_revision IS DISTINCT FROM cur.revision THEN
        overwrote := true;
        PERFORM public.notive_keep_version(cur);
    END IF;
    UPDATE public.notive_pages
    SET title = coalesce(p_title, title), content = coalesce(p_content, content)
    WHERE id = p_id
    RETURNING * INTO r;
    RETURN jsonb_build_object(
        'revision', r.revision, 'updated_at', r.updated_at, 'char_count', r.char_count,
        'title', r.title, 'overwrote', overwrote
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_rename_page(p_id uuid, p_title text)
RETURNS jsonb AS $$
DECLARE
    uid uuid := public.notive_me();
    r public.notive_pages;
BEGIN
    PERFORM public.notive_can_write(uid);
    UPDATE public.notive_pages SET title = coalesce(p_title, '')
    WHERE id = p_id AND user_id = uid AND deleted_at IS NULL
    RETURNING * INTO r;
    IF r.id IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    RETURN jsonb_build_object('revision', r.revision, 'updated_at', r.updated_at, 'char_count', r.char_count, 'title', r.title);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_set_pinned(p_id uuid, p_pinned boolean)
RETURNS void AS $$
DECLARE
    uid uuid := public.notive_me();
BEGIN
    PERFORM public.notive_can_write(uid);
    UPDATE public.notive_pages SET pinned = coalesce(p_pinned, false)
    WHERE id = p_id AND user_id = uid AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Restores the page as it was in a history version. The current text goes
-- into the history first, so a restore can be undone.
CREATE OR REPLACE FUNCTION public.notive_restore_version(p_version uuid)
RETURNS jsonb AS $$
DECLARE
    uid uuid := public.notive_me();
    v public.notive_page_versions;
    cur public.notive_pages;
    r public.notive_pages;
BEGIN
    PERFORM public.notive_can_write(uid);
    SELECT * INTO v FROM public.notive_page_versions WHERE id = p_version AND user_id = uid;
    IF v.id IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    SELECT * INTO cur FROM public.notive_pages WHERE id = v.page_id AND user_id = uid AND deleted_at IS NULL FOR UPDATE;
    IF cur.id IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    PERFORM public.notive_keep_version(cur);
    UPDATE public.notive_pages SET title = v.title, content = v.content WHERE id = cur.id RETURNING * INTO r;
    RETURN jsonb_build_object('revision', r.revision, 'updated_at', r.updated_at, 'char_count', r.char_count, 'title', r.title);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- The bin
-- Moves a page, or a folder with everything in it, to the bin as one batch.
CREATE OR REPLACE FUNCTION public.notive_trash(p_kind text, p_id uuid)
RETURNS jsonb AS $$
DECLARE
    uid uuid := public.notive_me();
    b uuid := gen_random_uuid();
    ids uuid[];
    nf int := 0;
    np int := 0;
BEGIN
    IF p_kind = 'page' THEN
        UPDATE public.notive_pages SET deleted_at = now(), deleted_batch = b
        WHERE id = p_id AND user_id = uid AND deleted_at IS NULL;
        GET DIAGNOSTICS np = ROW_COUNT;
    ELSIF p_kind = 'folder' THEN
        WITH RECURSIVE sub(id, n) AS (
            SELECT id, 0 FROM public.notive_folders WHERE id = p_id AND user_id = uid AND deleted_at IS NULL
            UNION ALL
            SELECT f.id, sub.n + 1 FROM public.notive_folders f JOIN sub ON f.parent_id = sub.id
            WHERE f.deleted_at IS NULL AND sub.n < 50
        )
        SELECT array_agg(id) INTO ids FROM sub;
        IF ids IS NOT NULL THEN
            UPDATE public.notive_folders SET deleted_at = now(), deleted_batch = b WHERE id = ANY (ids);
            GET DIAGNOSTICS nf = ROW_COUNT;
            UPDATE public.notive_pages SET deleted_at = now(), deleted_batch = b
            WHERE user_id = uid AND folder_id = ANY (ids) AND deleted_at IS NULL;
            GET DIAGNOSTICS np = ROW_COUNT;
        END IF;
    ELSE
        RAISE EXCEPTION 'NOTIVE_BAD_REQUEST';
    END IF;
    IF nf + np = 0 THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    RETURN jsonb_build_object('batch', b, 'folders', nf, 'pages', np);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- What's in a student's bin, one row per batch. With p_names false (the
-- support tool) no titles or names are returned.
DROP FUNCTION IF EXISTS public.notive_bin_of(uuid, boolean);
CREATE OR REPLACE FUNCTION public.notive_bin_of(uid uuid, p_names boolean)
RETURNS TABLE (batch uuid, deleted_at timestamptz, kind text, name text, folders int, pages int) AS $$
    WITH items AS (
        SELECT deleted_batch, deleted_at, 'folder' AS k, id, parent_id, name AS label FROM public.notive_folders
        WHERE user_id = uid AND deleted_at IS NOT NULL
        UNION ALL
        SELECT deleted_batch, deleted_at, 'page', id, NULL, title FROM public.notive_pages
        WHERE user_id = uid AND deleted_at IS NOT NULL
    )
    SELECT i.deleted_batch,
           min(i.deleted_at),
           CASE WHEN count(*) FILTER (WHERE i.k = 'folder') > 0 THEN 'folder' ELSE 'page' END,
           CASE WHEN p_names THEN coalesce(
               -- the folder the batch was deleted from: the one whose parent isn't in it
               min(i.label) FILTER (WHERE i.k = 'folder' AND NOT EXISTS (
                   SELECT 1 FROM items j WHERE j.k = 'folder' AND j.id = i.parent_id AND j.deleted_batch = i.deleted_batch)),
               min(i.label) FILTER (WHERE i.k = 'page')) END,
           (count(*) FILTER (WHERE i.k = 'folder'))::int,
           (count(*) FILTER (WHERE i.k = 'page'))::int
    FROM items i
    GROUP BY i.deleted_batch
    ORDER BY min(i.deleted_at) DESC;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

DROP FUNCTION IF EXISTS public.notive_bin();
CREATE OR REPLACE FUNCTION public.notive_bin()
RETURNS TABLE (batch uuid, deleted_at timestamptz, kind text, name text, folders int, pages int) AS $$
    SELECT * FROM public.notive_bin_of(public.notive_me(), true);
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- Restores a batch where it was. A folder whose parent is gone, or that
-- would now be more than 4 levels deep, comes back at the top level; so
-- does a page whose folder is gone.
CREATE OR REPLACE FUNCTION public.notive_restore_batch(uid uuid, p_batch uuid)
RETURNS jsonb AS $$
DECLARE
    r record;
    target uuid;
    nf int := 0;
    np int := 0;
    k int;
BEGIN
    FOR r IN
        SELECT f.id, f.parent_id FROM public.notive_folders f
        WHERE f.user_id = uid AND f.deleted_batch = p_batch
          AND NOT EXISTS (SELECT 1 FROM public.notive_folders p WHERE p.id = f.parent_id AND p.deleted_batch = p_batch)
    LOOP
        target := CASE WHEN EXISTS (
            SELECT 1 FROM public.notive_folders p WHERE p.id = r.parent_id AND p.user_id = uid AND p.deleted_at IS NULL
        ) THEN r.parent_id END;
        IF target IS NOT NULL
           AND public.notive_folder_level(target) + public.notive_folder_height(r.id, p_batch) > public.notive_limit('depth') THEN
            target := NULL;
        END IF;
        UPDATE public.notive_folders SET parent_id = target, deleted_at = NULL, deleted_batch = NULL WHERE id = r.id;
        nf := nf + 1;
    END LOOP;
    UPDATE public.notive_folders SET deleted_at = NULL, deleted_batch = NULL
    WHERE user_id = uid AND deleted_batch = p_batch;
    GET DIAGNOSTICS k = ROW_COUNT;
    nf := nf + k;
    UPDATE public.notive_pages pg
    SET deleted_at = NULL, deleted_batch = NULL,
        folder_id = CASE WHEN pg.folder_id IS NULL OR EXISTS (
            SELECT 1 FROM public.notive_folders f WHERE f.id = pg.folder_id AND f.user_id = uid AND f.deleted_at IS NULL
        ) THEN pg.folder_id END
    WHERE pg.user_id = uid AND pg.deleted_batch = p_batch;
    GET DIAGNOSTICS np = ROW_COUNT;
    IF nf + np = 0 THEN
        RAISE EXCEPTION 'NOTIVE_NOT_FOUND';
    END IF;
    RETURN jsonb_build_object('folders', nf, 'pages', np);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_restore(p_batch uuid)
RETURNS jsonb AS $$
    SELECT public.notive_restore_batch(public.notive_me(), p_batch);
$$ LANGUAGE sql SECURITY DEFINER SET search_path = public;

-- Deletes for good: one batch, or (p_batch null) the whole bin.
CREATE OR REPLACE FUNCTION public.notive_empty_bin(p_batch uuid DEFAULT NULL)
RETURNS jsonb AS $$
DECLARE
    uid uuid := public.notive_me();
    nf int;
    np int;
BEGIN
    DELETE FROM public.notive_pages
    WHERE user_id = uid AND deleted_at IS NOT NULL AND (p_batch IS NULL OR deleted_batch = p_batch);
    GET DIAGNOSTICS np = ROW_COUNT;
    DELETE FROM public.notive_folders
    WHERE user_id = uid AND deleted_at IS NOT NULL AND (p_batch IS NULL OR deleted_batch = p_batch);
    GET DIAGNOSTICS nf = ROW_COUNT;
    RETURN jsonb_build_object('folders', nf, 'pages', np);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Search across titles and text. Filters: inside a folder (and its
-- subfolders), a subject (pages under that subject's starter folder),
-- pinned only, and pages linked to a lesson or question. An empty query
-- with a filter lists the matching pages. Returns the line that matched,
-- cut to about 160 characters around the match.
DROP FUNCTION IF EXISTS public.notive_search(text, uuid, text, boolean, boolean);
CREATE OR REPLACE FUNCTION public.notive_search(
    p_query text, p_folder uuid DEFAULT NULL, p_subject text DEFAULT NULL,
    p_pinned boolean DEFAULT false, p_linked boolean DEFAULT false
)
RETURNS TABLE (page_id uuid, title text, folder_id uuid, line text, updated_at timestamptz, pinned boolean, origin_kind text) AS $$
DECLARE
    uid uuid := public.notive_me();
    q text := btrim(coalesce(p_query, ''));
    pat text;
BEGIN
    IF char_length(q) > 100 THEN
        q := left(q, 100);
    END IF;
    IF q = '' AND p_folder IS NULL AND p_subject IS NULL AND NOT coalesce(p_pinned, false) AND NOT coalesce(p_linked, false) THEN
        RETURN;
    END IF;
    pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    RETURN QUERY
    WITH RECURSIVE scope(id, n) AS (
        SELECT f.id, 0 FROM public.notive_folders f
        WHERE f.user_id = uid AND f.deleted_at IS NULL
          AND ((p_folder IS NOT NULL AND f.id = p_folder)
            OR (p_folder IS NULL AND p_subject IS NOT NULL AND f.subject = p_subject AND f.parent_id IS NULL))
        UNION ALL
        SELECT f.id, scope.n + 1 FROM public.notive_folders f JOIN scope ON f.parent_id = scope.id
        WHERE f.deleted_at IS NULL AND scope.n < 50
    ), hits AS (
        SELECT pg.*,
               (SELECT l FROM regexp_split_to_table(pg.search_text, E'\n') AS l
                WHERE q = '' OR l ILIKE pat LIMIT 1) AS hit_line,
               pg.title ILIKE pat AS in_title
        FROM public.notive_pages pg
        WHERE pg.user_id = uid AND pg.deleted_at IS NULL
          AND (q = '' OR pg.title ILIKE pat OR pg.search_text ILIKE pat)
          AND (p_folder IS NULL AND p_subject IS NULL OR pg.folder_id IN (SELECT s.id FROM scope s))
          AND (NOT coalesce(p_pinned, false) OR pg.pinned)
          AND (NOT coalesce(p_linked, false) OR pg.origin_kind <> 'notebook')
    )
    SELECT h.id, h.title, h.folder_id,
           CASE
               WHEN h.hit_line IS NULL THEN left(split_part(h.search_text, E'\n', 1), 160)
               WHEN q = '' OR char_length(h.hit_line) <= 160 THEN left(h.hit_line, 160)
               ELSE substr(h.hit_line, greatest(1, strpos(lower(h.hit_line), lower(q)) - 60), 160)
           END,
           h.updated_at, h.pinned, h.origin_kind
    FROM hits h
    ORDER BY h.in_title DESC, h.updated_at DESC
    LIMIT 50;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

-- ===== 10. Admin: counts and dates only, never titles or text =====
CREATE OR REPLACE FUNCTION public.notive_require_role(roles text[])
RETURNS void AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND admin_role = ANY (roles)) THEN
        RAISE EXCEPTION 'NOTIVE_NOT_ALLOWED';
    END IF;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_admin_usage()
RETURNS jsonb AS $$
DECLARE
    result jsonb;
BEGIN
    PERFORM public.notive_require_role(ARRAY['super_admin', 'analyst']);
    WITH staff AS (
        SELECT id FROM public.profiles WHERE admin_role IS NOT NULL
    ), paid_users AS (
        SELECT DISTINCT ssa.user_id
        FROM public.student_section_access ssa
        JOIN public.course_sections cs ON cs.id = ssa.section_id
        WHERE ssa.status IN ('active', 'free_grant') AND cs.includes_notive
          AND ssa.user_id NOT IN (SELECT id FROM staff)
    ), page_counts AS (
        -- Live pages only, to match the "Pages (live)" tile.
        SELECT user_id, count(*) AS n FROM public.notive_pages WHERE deleted_at IS NULL GROUP BY user_id
    ), first_hit AS (
        SELECT user_id, min(day) AS day FROM public.notive_events
        WHERE kind IN ('char_limit', 'page_limit') AND day >= current_date - 60
        GROUP BY user_id
    ), days AS (
        SELECT d::date AS day FROM generate_series(current_date - 29, current_date, interval '1 day') d
    )
    SELECT jsonb_build_object(
        'notebooks', (SELECT count(*) FROM public.notive_accounts),
        'notebooks_with_pages', (SELECT count(*) FROM page_counts),
        'pages_live', (SELECT count(*) FROM public.notive_pages WHERE deleted_at IS NULL),
        'pages_in_bin', (SELECT count(*) FROM public.notive_pages WHERE deleted_at IS NOT NULL),
        'folders_live', (SELECT count(*) FROM public.notive_folders WHERE deleted_at IS NULL),
        'pages_by_origin', (SELECT coalesce(jsonb_object_agg(origin_kind, n), '{}'::jsonb)
                            FROM (SELECT origin_kind, count(*) AS n FROM public.notive_pages GROUP BY origin_kind) o),
        'avg_pages_per_notebook', (SELECT round(avg(n), 1) FROM page_counts),
        'pages_created_7d', (SELECT count(*) FROM public.notive_pages WHERE created_at >= now() - interval '7 days'),
        'pages_created_30d', (SELECT count(*) FROM public.notive_pages WHERE created_at >= now() - interval '30 days'),
        'folders_created_30d', (SELECT count(*) FROM public.notive_folders WHERE created_at >= now() - interval '30 days' AND subject IS NULL),
        'opened_7d', (SELECT count(DISTINCT user_id) FROM public.notive_events
                      WHERE kind = 'opened' AND day >= current_date - 6 AND user_id NOT IN (SELECT id FROM staff)),
        'active_students_7d', (SELECT count(*) FROM public.profiles p LEFT JOIN auth.users u ON u.id = p.id
                               WHERE p.admin_role IS NULL
                                 AND GREATEST(p.session_last_seen, u.last_sign_in_at) >= now() - interval '7 days'),
        'paid_accounts', (SELECT count(*) FROM paid_users),
        'read_only_accounts', (SELECT count(*) FROM public.notive_accounts a
                               WHERE a.paid_seen_at IS NOT NULL AND NOT public.notive_has_paid(a.user_id)),
        'free_at_page_cap', (SELECT count(*) FROM page_counts pc
                             WHERE pc.n >= public.notive_limit('free_pages') AND NOT public.notive_has_paid(pc.user_id)),
        'char_limit_30d', (SELECT count(DISTINCT user_id) FROM public.notive_events WHERE kind = 'char_limit' AND day >= current_date - 29),
        'page_limit_30d', (SELECT count(DISTINCT user_id) FROM public.notive_events WHERE kind = 'page_limit' AND day >= current_date - 29),
        'limit_hit_60d', (SELECT count(*) FROM first_hit),
        'upgraded_within_14d', (SELECT count(*) FROM first_hit fh WHERE EXISTS (
            SELECT 1 FROM public.student_section_access ssa
            JOIN public.course_sections cs ON cs.id = ssa.section_id
            WHERE ssa.user_id = fh.user_id AND cs.includes_notive AND ssa.status IN ('active', 'free_grant')
              AND ssa.granted_at >= fh.day AND ssa.granted_at < fh.day + 15)),
        'per_day', (SELECT jsonb_agg(jsonb_build_object(
                'day', d.day,
                'pages', (SELECT count(*) FROM public.notive_pages pg WHERE pg.created_at >= d.day AND pg.created_at < d.day + 1),
                'folders', (SELECT count(*) FROM public.notive_folders f WHERE f.created_at >= d.day AND f.created_at < d.day + 1 AND f.subject IS NULL),
                'opened', (SELECT count(*) FROM public.notive_events e WHERE e.kind = 'opened' AND e.day = d.day)
            ) ORDER BY d.day) FROM days d)
    ) INTO result;
    RETURN result;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

-- Support: a student's bin by email, with dates and counts only.
DROP FUNCTION IF EXISTS public.notive_admin_bin(text);
CREATE OR REPLACE FUNCTION public.notive_admin_bin(p_email text)
RETURNS TABLE (user_id uuid, batch uuid, deleted_at timestamptz, purge_on date, kind text, folders int, pages int) AS $$
DECLARE
    uid uuid;
BEGIN
    PERFORM public.notive_require_role(ARRAY['super_admin', 'support']);
    SELECT p.id INTO uid FROM public.profiles p WHERE lower(p.email) = lower(btrim(p_email)) LIMIT 1;
    IF uid IS NULL THEN
        RAISE EXCEPTION 'NOTIVE_NO_STUDENT';
    END IF;
    RETURN QUERY
    SELECT uid, b.batch, b.deleted_at, (b.deleted_at + interval '30 days')::date, b.kind, b.folders, b.pages
    FROM public.notive_bin_of(uid, false) b;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.notive_admin_restore(p_user uuid, p_batch uuid)
RETURNS jsonb AS $$
BEGIN
    PERFORM public.notive_require_role(ARRAY['super_admin', 'support']);
    RETURN public.notive_restore_batch(p_user, p_batch);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- ===== 11. Who may call what =====
-- Internal helpers: not callable from the app.
REVOKE EXECUTE ON FUNCTION public.notive_has_paid(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_access(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_folder_level(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_folder_height(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_keep_version(public.notive_pages) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_can_write(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_status_json(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_bin_of(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_restore_batch(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_require_role(text[]) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notive_me() FROM PUBLIC, anon, authenticated;

-- Signed-in students (each function works on the caller's own notebook).
DO $$
DECLARE
    fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY[
        'notive_status()', 'notive_open()', 'notive_set_welcomed()', 'notive_set_prefs(jsonb)',
        'notive_touch_recent(uuid)', 'notive_log_limit(text)',
        'notive_create_folder(uuid, text)', 'notive_rename_folder(uuid, text)', 'notive_reorder(text, uuid, uuid[])',
        'notive_create_page(uuid, text)', 'notive_duplicate_page(uuid)', 'notive_save_page(uuid, text, jsonb, int)',
        'notive_rename_page(uuid, text)', 'notive_set_pinned(uuid, boolean)', 'notive_restore_version(uuid)',
        'notive_trash(text, uuid)', 'notive_bin()', 'notive_restore(uuid)', 'notive_empty_bin(uuid)',
        'notive_search(text, uuid, text, boolean, boolean)',
        -- These check the caller's admin role themselves.
        'notive_admin_usage()', 'notive_admin_bin(text)', 'notive_admin_restore(uuid, uuid)'
    ] LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon', fn);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', fn);
    END LOOP;
END;
$$;

-- ===== 12. Nightly clean-up =====
-- The bin keeps things 30 days; page history 24 hours. Accounts that still
-- have paid Notive keep their "had paid" date fresh.
CREATE OR REPLACE FUNCTION public.notive_nightly()
RETURNS jsonb AS $$
DECLARE
    np int;
    nf int;
    nv int;
BEGIN
    DELETE FROM public.notive_pages WHERE deleted_at < now() - interval '30 days';
    GET DIAGNOSTICS np = ROW_COUNT;
    DELETE FROM public.notive_folders WHERE deleted_at < now() - interval '30 days';
    GET DIAGNOSTICS nf = ROW_COUNT;
    DELETE FROM public.notive_page_versions WHERE taken_at < now() - interval '24 hours';
    GET DIAGNOSTICS nv = ROW_COUNT;
    DELETE FROM public.notive_events WHERE day < current_date - 400;
    UPDATE public.notive_accounts a SET paid_seen_at = now()
    WHERE a.paid_seen_at IS NOT NULL AND public.notive_has_paid(a.user_id);
    RETURN jsonb_build_object('pages', np, 'folders', nf, 'versions', nv);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.notive_nightly() FROM PUBLIC, anon, authenticated;

-- Supabase Cron (pg_cron), every night at 03:30 UTC. Re-running this file
-- updates the same job.
CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.schedule(
    'notive-nightly',
    '30 3 * * *',
    $$SELECT public.notive_nightly()$$
);

-- ===== Handy queries (run separately; not part of the setup) =====
--
-- Run the clean-up now:
--   SELECT public.notive_nightly();
--
-- See the job's recent runs:
--   SELECT status, return_message, start_time FROM cron.job_run_details
--   WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'notive-nightly')
--   ORDER BY start_time DESC LIMIT 10;
