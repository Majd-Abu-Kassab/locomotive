-- Courses can be "view only" (not on sale yet) while their material is being
-- added. Students still see the course and its study blocks, but can't buy
-- its sections; the order route refuses them too. Access already bought is
-- not affected. Every existing course stays on sale.
-- Safe to re-run.
ALTER TABLE public.courses
    ADD COLUMN IF NOT EXISTS on_sale boolean NOT NULL DEFAULT true;
