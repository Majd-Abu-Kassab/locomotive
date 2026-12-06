-- ============================================
-- LOCOMOTIVE — Analytics: admins can read every student's tests
-- Run once in the Supabase SQL Editor. Safe to run again.
-- ============================================
--
-- The Analytics tab (Student Roster, the platform numbers, subject performance
-- and question analytics) only showed the signed-in admin's own tests: each
-- account could read only its own test results. These rules let every admin
-- role read all of them, using the same is_any_admin() check as the other
-- admin rules (unify-admin-rls.sql). Students still see only their own.
-- Reading only: nobody gets to change or delete tests through these.

DROP POLICY IF EXISTS "Admins can view all test results" ON public.test_results;
CREATE POLICY "Admins can view all test results" ON public.test_results
    FOR SELECT USING (public.is_any_admin());

DROP POLICY IF EXISTS "Admins can view all test answers" ON public.test_answers;
CREATE POLICY "Admins can view all test answers" ON public.test_answers
    FOR SELECT USING (public.is_any_admin());

DROP POLICY IF EXISTS "Admins can view all topic progress" ON public.user_topic_progress;
CREATE POLICY "Admins can view all topic progress" ON public.user_topic_progress
    FOR SELECT USING (public.is_any_admin());

-- Check: the read rules on these tables (the admin ones should be listed).
SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('test_results', 'test_answers', 'user_topic_progress')
ORDER BY tablename, policyname;
