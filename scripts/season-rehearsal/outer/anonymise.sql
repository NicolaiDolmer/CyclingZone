-- First thing after the restore, before any game code runs: no e-mail address, no Discord
-- identity and no user name is left in the copy, and mail, push and Discord messages are off.
-- The first query fails anywhere but in the copy, and psql stops there.
SELECT this_is_the_copy FROM rehearsal.marker;
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE public.users SET email = id || '@example.invalid', username = 'u' || replace(id::text, '-', ''),
  discord_id = NULL, discord_handle = NULL, discord_dm_enabled = false;
UPDATE public.teams SET manager_name = 'M' WHERE manager_name IS NOT NULL;
-- What players and admins have written to or about each other.
UPDATE public.transfer_offers SET message = '' WHERE message <> '';
UPDATE public.swap_offers SET message = '' WHERE message <> '';
UPDATE public.rider_watchlist SET note = '' WHERE note <> '';
UPDATE public.admin_log SET description = '' WHERE description <> '';
TRUNCATE public.discord_settings, public.discord_dm_outbox, public.discord_webhook_outbox, public.push_queue,
  public.push_subscriptions, public.race_notify_outbox, public.training_condition_timeout_outbox;
-- The change of season puts its two Discord messages in a queue. An address that cannot exist
-- keeps that step in the rehearsal; nothing here empties the queue.
INSERT INTO public.discord_settings (webhook_name, webhook_url, is_default) VALUES ('rehearsal', 'https://discord.invalid/rehearsal', true);
UPDATE public.app_config SET value = '"off"'::jsonb
  WHERE key IN ('push_enabled', 'discord_player_dm') OR key LIKE 'email\_loop\_%';
COMMIT;
