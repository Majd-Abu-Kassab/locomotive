-- ============================================
-- LOCOMOTIVE — Optional description under each lesson
-- Run in the Supabase SQL Editor BEFORE deploying the code that uses it
-- (saving a topic in the admin writes this column). Safe to re-run.
-- ============================================
--
-- The client wants a description below each video (2026-12-04). It's
-- optional: when it's empty, students see nothing extra. It uses the same
-- formatting as questions (bold, italic, math) and is readable by anyone,
-- like the lesson's name. Admins edit it with the rest of the topic.

ALTER TABLE public.topics
    ADD COLUMN IF NOT EXISTS description text;
