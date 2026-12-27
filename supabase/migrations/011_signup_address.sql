BEGIN;

ALTER TABLE public.signups

  ADD COLUMN IF NOT EXISTS
    address_line_1 text,

  ADD COLUMN IF NOT EXISTS
    address_line_2 text,

  ADD COLUMN IF NOT EXISTS
    postal_code text;

NOTIFY pgrst, 'reload schema';

COMMIT;