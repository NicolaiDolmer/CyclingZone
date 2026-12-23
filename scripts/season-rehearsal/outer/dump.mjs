// The only step that knows the production address. It reads, and nothing else: one pg_dump in
// a read-only transaction. The address is split into PG* variables that are handed to the
// container by name, so neither the address nor the password is on a command line.
import { spawnSync } from 'node:child_process';
import { openSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { pgEnvFromDsn } from '../../db-lib.mjs';

// Players' private messages, feedback and tracking, and every queue with a receiver in it.
// The rehearsal does not need their rows, so they never leave production.
export const TABLES_WITHOUT_ROWS = Object.freeze([
  'dm_messages', 'dm_reads', 'dm_reports', 'dm_conversations', 'dm_conversation_hides', 'dm_blocks',
  'player_feedback', 'survey_responses', 'survey_completions', 'signup_attribution', 'rider_profile_views',
  'identity_events', 'player_events', 'forum_posts', 'forum_replies', 'forum_reactions', 'forum_reports',
  'forum_thread_reads', 'forum_thread_views', 'forum_poll_votes', 'forum_poll_options', 'forum_category_mutes',
  'push_subscriptions', 'push_queue', 'discord_dm_outbox', 'discord_webhook_outbox', 'discord_settings',
  'race_notify_outbox', 'training_condition_timeout_outbox', 'notifications',
  'founder_supporter_waitlist', 'launch_waitlist', 'fairplay_flags', 'fairplay_whitelisted_pairs', 'nps_responses',
  'email_events', 'email_log', 'private_config_history',
  '*backup*', // old copies of any table, with what was in it then
]);
// Functions in public, and triggers on its tables, use these. Without them the change of season
// stops halfway in the copy. They come empty: their rows are players' ideas and votes, and old copies.
export const HELPER_SCHEMAS = Object.freeze(['cyclingzone_internal', 'community_ideas', 'roadmap_contrib', 'ops_monitor']);

export function dumpArguments() {
  return ['--schema=public', ...HELPER_SCHEMAS.map((schema) => `--schema=${schema}`), '--format=custom', '--compress=zstd:3', '--lock-wait-timeout=10s', '--no-password',
    ...TABLES_WITHOUT_ROWS.map((table) => `--exclude-table-data=public.${table}`),
    ...HELPER_SCHEMAS.map((schema) => `--exclude-table-data=${schema}.*`), '--file=/dump/copy.dump'];
}

export function dockerArguments({ image, directory, names, user }) {
  return ['run', '--rm', '--init', '--name', 'szr-dump', '--log-driver', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', user, ...names.flatMap((name) => ['--env', name]), '--volume', `${directory}:/dump`,
    '--entrypoint', 'pg_dump', image, ...dumpArguments()];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let status = 1;
  try {
    const [image, directory, rawLog] = process.argv.slice(2);
    const pg = { ...pgEnvFromDsn(process.env.DB_URL ?? ''),
      PGOPTIONS: '-c default_transaction_read_only=on -c idle_in_transaction_session_timeout=0' };
    const raw = openSync(rawLog, 'a', 0o600);
    const { PATH, HOME } = process.env;
    status = spawnSync('docker', dockerArguments({
      image, directory, names: Object.keys(pg), user: `${process.getuid()}:${process.getgid()}`,
    }), { env: { PATH, HOME, ...pg }, stdio: ['ignore', raw, raw], timeout: 45 * 60_000 }).status ?? 1;
  } catch { /* No text: the error may contain the address. The exit code says it failed. */ }
  process.exit(status === 0 ? 0 : 1);
}
