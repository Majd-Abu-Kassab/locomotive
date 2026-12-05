-- ============================================
-- LOCOMOTIVE — Users tab: every account, and deleting one for good
-- Run this ENTIRE file once in the Supabase SQL Editor, BEFORE deploying the
-- Users tab (until then the tab says to run it). Safe to run again.
-- ============================================
--
-- admin_list_users()        every account with its name, sign-in details and
--                           a summary of its data.A Super admins only.
-- admin_delete_user(target) deletes the account and everything about it, as
--                           if it never existed: sign-in, profile, course
--                           access, payments, tests, Memotive, progress, study
--                           time, schedule, notifications and support
--                           messages. All or nothing: if any part fails,
--                           nothing is deleted. Super admins only; never your
--                           own account or an admin's (remove the role in Team
--                           first). It can't be undone.
--
-- PayPal keeps its own record of payments, and Supabase's daily backups keep
-- old copies for a while; neither is touched here.

-- ===== 1. The list =====
CREATE OR REPLACE FUNCTION public.admin_list_users()
RETURNS TABLE (
    id uuid,
    email text,
    first_name text,
    last_name text,
    admin_role text,
    created_at timestamptz,
    last_active timestamptz,
    providers text[],
    access_count int,
    paid_count int,
    paid_total numeric,
    test_count int
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    -- IS NOT TRUE, not NOT: is_super_admin() is NULL (not false) for non-admins.
    IF public.is_super_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'Only super admins can see all accounts.' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT
        u.id,
        u.email::text,
        p.first_name,
        p.last_name,
        p.admin_role::text,
        u.created_at,
        -- Latest sign-in, or the heartbeat sent while a tab is open.
        GREATEST(u.last_sign_in_at, p.session_last_seen),
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(u.raw_app_meta_data -> 'providers', '[]'::jsonb))),
        (SELECT count(*)::int FROM public.student_section_access a WHERE a.user_id = u.id AND a.status IN ('active', 'free_grant')),
        (SELECT count(*)::int FROM public.payments pay WHERE pay.user_id = u.id AND pay.status = 'paid'),
        (SELECT COALESCE(sum(pay.amount), 0) FROM public.payments pay WHERE pay.user_id = u.id AND pay.status = 'paid'),
        (SELECT count(*)::int FROM public.test_results t WHERE t.user_id = u.id)
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    ORDER BY u.created_at DESC;
END $$;

REVOKE ALL ON FUNCTION public.admin_list_users() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_users() TO authenticated;

-- ===== 2. Deleting an account =====
CREATE OR REPLACE FUNCTION public.admin_delete_user(target uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    who_email text;
    who_role text;
    gone jsonb := '{}'::jsonb;
    t text;
    n int;
BEGIN
    -- IS NOT TRUE, not NOT: is_super_admin() is NULL (not false) for non-admins.
    IF public.is_super_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'Only super admins can delete accounts.' USING ERRCODE = '42501';
    END IF;
    IF target = auth.uid() THEN
        RAISE EXCEPTION 'You can''t delete your own account.';
    END IF;
    SELECT u.email, p.admin_role INTO who_email, who_role
    FROM auth.users u LEFT JOIN public.profiles p ON p.id = u.id
    WHERE u.id = target;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This account doesn''t exist (it may already be deleted).';
    END IF;
    IF who_role IS NOT NULL THEN
        RAISE EXCEPTION 'This account is on the admin team. Remove its role in Team first.';
    END IF;

    -- Most of these would go with the account anyway (ON DELETE CASCADE).
    -- Deleting them here first also covers any table without that rule, and
    -- counts what was removed.
    DELETE FROM public.test_answers
    WHERE test_result_id IN (SELECT r.id FROM public.test_results r WHERE r.user_id = target);
    GET DIAGNOSTICS n = ROW_COUNT;
    gone := gone || jsonb_build_object('test_answers', n);

    FOREACH t IN ARRAY ARRAY[
        'test_sessions', 'test_results', 'user_topic_progress', 'study_activity', 'schedule_events',
        'memotive_reviews', 'memotive_cards', 'memotive_notes', 'memotive_decks', 'memotive_settings',
        'notifications', 'student_section_access', 'payments'
    ] LOOP
        IF to_regclass('public.' || t) IS NOT NULL THEN
            EXECUTE format('DELETE FROM public.%I WHERE user_id = $1', t) USING target;
            GET DIAGNOSTICS n = ROW_COUNT;
            gone := gone || jsonb_build_object(t, n);
        END IF;
    END LOOP;

    -- Support messages are kept by email too: also the ones sent signed out.
    DELETE FROM public.support_messages
    WHERE user_id = target OR (who_email IS NOT NULL AND lower(email) = lower(who_email));
    GET DIAGNOSTICS n = ROW_COUNT;
    gone := gone || jsonb_build_object('support_messages', n);

    -- Coupons they made (admins only, so normally none) stay, without a maker.
    UPDATE public.coupons SET created_by = NULL WHERE created_by = target;

    DELETE FROM public.profiles WHERE id = target;
    -- Last, the account itself: its sign-in methods and sessions go with it,
    -- so they're signed out everywhere.
    DELETE FROM auth.users WHERE id = target;

    RETURN gone;
END $$;

REVOKE ALL ON FUNCTION public.admin_delete_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_user(uuid) TO authenticated;

-- Check: both functions exist.
SELECT proname FROM pg_proc WHERE proname IN ('admin_list_users', 'admin_delete_user') ORDER BY proname;
