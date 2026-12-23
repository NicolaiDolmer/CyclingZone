-- #8931: kontakten til "Deltag" i ungdomsløb. ADDITIV og idempotent; starter slukket.
-- Ejeren tænder den, når sæsonens grupper er lagt om og talt op, og siden er live.
-- Rollback: UPDATE public.app_config SET value = '"off"'::jsonb WHERE key = 'youth_join';
INSERT INTO public.app_config (key, value, description) VALUES ('youth_join', '"off"'::jsonb,
  'Stage flag (off|beta|on) for joining the youth races (#8931): a team without a youth place signs up and takes one from a computer team. Off = no sign-ups and no queue. Starts off; the owner flips it, once the season''s youth groups are in place and the page is live.')
ON CONFLICT (key) DO NOTHING;
