-- ============================================
-- LOCOMOTIVE — Questions and answers stay on the server, STEP 2 of 2
-- Run this ENTIRE file in the Supabase SQL Editor AFTER the new code is live
-- (and after step 1, secure-questions.sql). From then on only admins read the
-- questions table, and only the server saves test results. The old code
-- can't run tests after this, so make sure the new code is deployed first.
-- Safe to re-run.
-- ============================================

-- ===== 1. Close the questions table =====
-- Admins keep reading and editing it through "Admins can manage questions".
DROP POLICY IF EXISTS "Questions are publicly readable" ON public.questions;

-- Create Test still shows how many questions each topic has: the counts view
-- runs with its owner's rights (it only exposes counts; secure-questions.sql
-- defines it).
ALTER VIEW public.question_topic_counts SET (security_invoker = false);
GRANT SELECT ON public.question_topic_counts TO anon, authenticated;


-- ===== 2. Students no longer write their own results =====
-- Only submit_test saves results (students can still rename their tests).
DROP POLICY IF EXISTS "Users can insert own test results" ON public.test_results;
DROP POLICY IF EXISTS "Users can insert own test answers" ON public.test_answers;
REVOKE INSERT ON public.test_results FROM anon, authenticated;
REVOKE INSERT, UPDATE ON public.test_answers FROM anon, authenticated;
