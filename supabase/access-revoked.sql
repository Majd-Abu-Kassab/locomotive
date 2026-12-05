-- Student Access: a new "revoked" status for access an admin took away.
-- The Revoke button used to save "refunded", which looked like a real refund
-- even when no money was involved. "refunded" now only means the payment
-- behind the access was refunded.
--
-- Run once in the Supabase SQL Editor, BEFORE deploying the code that uses it
-- (until then, the Revoke button gets "violates check constraint").
-- Safe to run again.

-- 1. Allow "revoked". The old check's name depends on how the table was made,
--    so drop whichever check covers status.
DO $$
DECLARE c record;
BEGIN
    FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.student_section_access'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE public.student_section_access DROP CONSTRAINT %I', c.conname);
    END LOOP;
END $$;

ALTER TABLE public.student_section_access
    ADD CONSTRAINT student_section_access_status_check
    CHECK (status IN ('active', 'free_grant', 'refunded', 'revoked'));

-- 2. Earlier revokes were saved as "refunded". Any with no refunded payment
--    behind them were revokes.
UPDATE public.student_section_access a
SET status = 'revoked'
WHERE a.status = 'refunded'
  AND NOT EXISTS (
      SELECT 1 FROM public.payments p
      WHERE p.status = 'refunded'
        AND (p.id = a.payment_id OR (p.user_id = a.user_id AND p.section_id = a.section_id))
  );

-- Check: access rows by status.
SELECT status, count(*) AS rows FROM public.student_section_access GROUP BY status ORDER BY status;
