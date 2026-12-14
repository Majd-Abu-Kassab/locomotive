-- Monthly subscriptions for Memotive and Notive (PayPal Subscriptions).
-- Prices (client, 2026-12-15): Memotive €3.97, Notive €4.97, both €7.37 a month.
-- Run AFTER schema-payments.sql, schema-memotive.sql and notive.sql.
-- Safe to re-run.
--
-- Every write happens on the server with the service role (the PayPal routes
-- and webhook). Students can only read their own subscription.

-- ===== 1. PayPal plans, created by the server on first use =====
-- One product + monthly plan per code and PayPal mode (sandbox / live).
CREATE TABLE IF NOT EXISTS public.paypal_plans (
    mode text NOT NULL CHECK (mode IN ('sandbox', 'live')),
    code text NOT NULL CHECK (code IN ('memotive', 'notive', 'both')),
    price numeric(10,2) NOT NULL,
    paypal_product_id text NOT NULL,
    paypal_plan_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (mode, code, price)
);
ALTER TABLE public.paypal_plans ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role reads or writes it.
REVOKE ALL ON public.paypal_plans FROM anon, authenticated;

-- ===== 2. Subscriptions =====
CREATE TABLE IF NOT EXISTS public.subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    plan text NOT NULL CHECK (plan IN ('memotive', 'notive', 'both')),
    price numeric(10,2) NOT NULL,
    paypal_subscription_id text NOT NULL UNIQUE,
    -- PayPal's status: APPROVAL_PENDING, APPROVED, ACTIVE, SUSPENDED, CANCELLED, EXPIRED.
    status text NOT NULL,
    -- Access lasts until here (plus a short grace for PayPal's retries).
    paid_through timestamptz,
    cancelled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subscriptions_user_idx ON public.subscriptions (user_id, created_at DESC);

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.subscriptions FROM anon, authenticated;
GRANT SELECT ON public.subscriptions TO authenticated;
DROP POLICY IF EXISTS "Users can view own subscriptions" ON public.subscriptions;
CREATE POLICY "Users can view own subscriptions" ON public.subscriptions
    FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Admins can view all subscriptions" ON public.subscriptions;
-- Any staff role, like the payments ledger (is_any_admin in unify-admin-rls.sql).
CREATE POLICY "Admins can view all subscriptions" ON public.subscriptions
    FOR SELECT USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND admin_role IS NOT NULL));

-- ===== 3. Subscription payments go in the existing payments ledger =====
-- section_id is null for them; plan names the subscription. One row per
-- PayPal sale, so a repeated webhook can't record a payment twice.
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS subscription_plan text;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS paypal_sale_id text;
CREATE UNIQUE INDEX IF NOT EXISTS payments_paypal_sale_id_key
    ON public.payments (paypal_sale_id) WHERE paypal_sale_id IS NOT NULL;

-- ===== 4. Access =====
-- Days of access kept after a missed renewal while PayPal retries it.
-- Keep in step with SUBSCRIPTION_GRACE_DAYS in src/lib/subscriptions.ts.
CREATE OR REPLACE FUNCTION public.sub_covers(uid uuid, product text)
RETURNS boolean AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.subscriptions s
        WHERE s.user_id = uid
          AND (s.plan = product OR s.plan = 'both')
          AND s.paid_through IS NOT NULL
          AND s.paid_through + interval '3 days' > now()
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.sub_covers(uuid, text) FROM PUBLIC, anon, authenticated;

-- Same as in schema-memotive.sql and notive.sql, which also include the
-- subscription check, so re-running any of the three keeps it.
CREATE OR REPLACE FUNCTION public.memotive_has_unlimited(uid uuid)
RETURNS boolean AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.student_section_access ssa
        JOIN public.course_sections cs ON cs.id = ssa.section_id
        WHERE ssa.user_id = uid
          AND ssa.status IN ('active', 'free_grant')
          AND cs.includes_memotive
    ) OR EXISTS (
        SELECT 1 FROM public.profiles WHERE id = uid AND admin_role IS NOT NULL
    ) OR public.sub_covers(uid, 'memotive');
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.memotive_has_unlimited(uuid) FROM PUBLIC, anon, authenticated;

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
REVOKE EXECUTE ON FUNCTION public.notive_has_paid(uuid) FROM PUBLIC, anon, authenticated;

-- ===== 5. Which products a course part (or a staff role) already covers =====
-- Subscriptions are left out on purpose: this says whether there is any
-- point in subscribing.
CREATE OR REPLACE FUNCTION public.plan_coverage(uid uuid)
RETURNS jsonb AS $$
    SELECT jsonb_build_object(
        'memotive', EXISTS (
            SELECT 1 FROM public.student_section_access ssa
            JOIN public.course_sections cs ON cs.id = ssa.section_id
            WHERE ssa.user_id = uid AND ssa.status IN ('active', 'free_grant') AND cs.includes_memotive
        ) OR EXISTS (SELECT 1 FROM public.profiles WHERE id = uid AND admin_role IS NOT NULL),
        'notive', EXISTS (
            SELECT 1 FROM public.student_section_access ssa
            JOIN public.course_sections cs ON cs.id = ssa.section_id
            WHERE ssa.user_id = uid AND ssa.status IN ('active', 'free_grant') AND cs.includes_notive
        ) OR EXISTS (SELECT 1 FROM public.profiles WHERE id = uid AND admin_role IS NOT NULL)
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.plan_coverage(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plan_coverage(uuid) TO service_role;

-- What the Upgrade page reads: the caller's own coverage.
CREATE OR REPLACE FUNCTION public.my_plan_coverage()
RETURNS jsonb AS $$
    SELECT public.plan_coverage(auth.uid());
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.my_plan_coverage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_plan_coverage() TO authenticated;
