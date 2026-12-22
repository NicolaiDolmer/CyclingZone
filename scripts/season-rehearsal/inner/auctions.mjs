// G12: a season cutover with auctions open (#8875). The auctions that are open in production when the
// copy is made are opened again with ends after 17:00, and one of each kind that matters is added.
//   --part=supported  is #8875 in the code under test at all?
//   --part=seed       opens the auctions, on Saturday 26/12 before 17:00
//   --part=blocked    switch off: the cutover waits for them, as today
//   --part=warn       the message to teams that will be short of wages
//   --part=pause      while the cutover is stopped half-way: nobody can bid and nothing is settled
//   --part=opened     the new season has just opened
//   --part=settle     every auction closes, and the clock runs once more
import { MANAGER } from './controls.mjs';
import { argument, openDatabase, openGame, result, run, S6 } from './lib.mjs';

const IN_THE_PAUSE = '2026-12-26T16:05:00Z';
const SUNDAY = '2026-12-27T12:00:00Z';
const ALL_CLOSED = '2026-12-29T12:00:00Z';
const PRICE = 10_000;
const PLAIN = 12;
const AT_LEAST_OPEN = 20;
const PAUSED = 'auctions_paused_season_change';
const KINDS = ['free', 'own', 'expiredSold', 'expiredUnsold', 'poor'];
const OPEN = `('active', 'extended')`;
/** Yes or no as a number: how many teams it is does not belong in a public log. */
const any = (count) => (count > 0 ? 1 : 0);

const NOT_BUSY = `AND NOT r.is_retired AND NOT COALESCE(r.is_academy, false) AND COALESCE(r.squad, 'senior') = 'senior' AND r.pending_team_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM auctions a WHERE a.rider_id = r.id AND a.status IN ${OPEN})
  AND NOT EXISTS (SELECT 1 FROM transfer_listings l WHERE l.rider_id = r.id AND l.status IN ('open', 'negotiating'))`;
// A seller keeps a full squad after the season change, so that no other rule stops the sale.
const SELLERS = `SELECT DISTINCT ON (r.team_id) r.id, r.team_id FROM riders r JOIN teams t ON t.id = r.team_id
  WHERE ${MANAGER} AND t.parked_at IS NULL ${NOT_BUSY} AND r.contract_end_season IS NOT DISTINCT FROM $1 AND r.id <> ALL($2::uuid[]) AND t.id <> ALL($3::uuid[])
    AND (SELECT count(*) FROM riders o WHERE o.team_id = t.id AND NOT o.is_retired AND NOT COALESCE(o.is_academy, false) AND o.contract_end_season > 6) >= 15
  ORDER BY r.team_id, r.id`;
const FREE = `SELECT r.id, NULL::uuid AS team_id FROM riders r WHERE r.team_id IS NULL AND r.ai_team_id IS NULL ${NOT_BUSY} AND r.id <> ALL($1::uuid[]) ORDER BY r.id LIMIT 50`;
// The buyers have money, room in the squad and no bids elsewhere.
const BUYERS = `SELECT t.id FROM teams t WHERE ${MANAGER} AND t.parked_at IS NULL AND NOT COALESCE(t.transfer_frozen, false) AND t.user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM auctions a WHERE a.status IN ${OPEN} AND a.current_bidder_id = t.id)
    AND NOT EXISTS (SELECT 1 FROM auction_proxy_bids p JOIN auctions a ON a.id = p.auction_id WHERE a.status IN ${OPEN} AND p.team_id = t.id)
    AND (SELECT count(*) FROM riders r WHERE r.team_id = t.id AND NOT r.is_retired) BETWEEN 10 AND 25
    AND EXISTS (SELECT 1 FROM riders r WHERE r.team_id = t.id AND NOT r.is_retired AND NOT COALESCE(r.is_academy, false) AND r.contract_end_season > 6 AND r.salary > 0)
  ORDER BY t.balance DESC, t.id LIMIT 2`;

/** Work on the copy that the game's own triggers must not answer. */
async function quietly(db, work) {
  await db.query('BEGIN');
  await db.query('SET LOCAL session_replication_role = replica');
  await work();
  await db.query('COMMIT');
}

/** The riders the game itself retires when season 7 starts. They may not be on auction then. */
async function retiring(db, supabase) {
  const { SEASON_RIDER_COLUMNS, willRetireAtSeasonStart } = await import('/app/backend/lib/riderProgressionEngine.js');
  const { RETIREMENT_NOTICE_COLUMNS } = await import('/app/backend/lib/retirementNotice.js');
  const old = (await db.query('SELECT id FROM riders WHERE NOT is_retired AND (birthdate < DATE \'1996-01-01\' OR retirement_notice_season IS NOT NULL) ORDER BY id')).map(({ id }) => id);
  const out = [];
  for (let from = 0; from < old.length; from += 100) {
    const { data, error } = await supabase.from('riders').select(`${SEASON_RIDER_COLUMNS}, ${RETIREMENT_NOTICE_COLUMNS}`).in('id', old.slice(from, from + 100));
    if (error) throw error;
    out.push(...data.filter((rider) => willRetireAtSeasonStart(rider, 7)).map(({ id }) => id));
  }
  return out;
}

const bid = async (supabase, auctionId, teamId, amount) => (await supabase.rpc('place_auction_bid_6181',
  { p_auction_id: auctionId, p_team_id: teamId, p_amount: amount, p_bid_time: new Date().toISOString() })).error;

const newAuction = (riderId, teamId, end) => ({ rider_id: riderId, seller_team_id: teamId, starting_price: PRICE, current_price: PRICE, min_increment: 1000,
  requested_start: new Date().toISOString(), calculated_end: end, status: 'active' });

export async function seed(db, supabase) {
  await db.query(`CREATE TABLE rehearsal.auction_cases (kind text, auction_id uuid, rider_id uuid, team_id uuid, winner_id uuid);
    CREATE TABLE rehearsal.loans_before AS SELECT id FROM loans`);
  const leaving = await retiring(db, supabase);
  // Production's own open auctions: one in five would have ended while the season changes.
  await quietly(db, () => db.query(`UPDATE auctions a SET status = o.status, actual_end = o.actual_end,
      calculated_end = CASE WHEN o.n % 5 = 1 THEN $1::timestamptz ELSE $2::timestamptz + o.n * interval '1 minute' END
    FROM (SELECT b.*, row_number() OVER (ORDER BY b.id) AS n FROM rehearsal.auctions_open b JOIN riders r ON r.id = b.rider_id
      WHERE NOT r.is_retired AND r.id <> ALL($3::uuid[])) o WHERE a.id = o.id`, [IN_THE_PAUSE, SUNDAY, leaving]));

  const [buyer, poor] = (await db.query(BUYERS)).map(({ id }) => id);
  const taken = [buyer, poor].filter(Boolean);
  const free = (await db.query(FREE, [leaving]))[0];
  const [expiredSold, expiredUnsold] = await db.query(SELLERS, [6, leaving, taken]);
  taken.push(...[expiredSold, expiredUnsold].filter(Boolean).map((rider) => rider.team_id));
  const [own, sold, spare, ...plain] = [...await db.query(SELLERS, [7, leaving, taken]), ...await db.query(SELLERS, [8, leaving, taken])]
    .filter((rider, index, all) => all.findIndex((one) => one.team_id === rider.team_id) === index);

  const open = async (kind, rider, end, winner) => {
    if (!rider || (KINDS.includes(kind) && !buyer)) return;
    const { data, error } = await supabase.from('auctions').insert(newAuction(rider.id, rider.team_id ?? buyer, end)).select('id').single();
    if (error) throw error;
    if (winner) {
      const refused = await bid(supabase, data.id, winner, PRICE);
      if (refused) throw refused;
      const { error: leadError } = await supabase.from('auctions').update({ current_bidder_id: winner, current_price: PRICE }).eq('id', data.id);
      if (leadError) throw leadError;
    }
    await db.query('INSERT INTO rehearsal.auction_cases VALUES ($1, $2, $3, $4, $5)', [kind, data.id, rider.id, rider.team_id, winner ?? null]);
  };
  await open('free', free, IN_THE_PAUSE, buyer);
  await open('own', own, SUNDAY, buyer);
  await open('expiredSold', expiredSold, SUNDAY, buyer);
  await open('expiredUnsold', expiredUnsold, SUNDAY);
  if (poor) {
    // Money for the bid and nothing more, and wages no sponsor pays. The controls compare with the same start.
    await quietly(db, async () => {
      for (const table of ['public.teams', 'rehearsal.teams_before']) await db.query(`UPDATE ${table} SET balance = $2 WHERE id = $1`, [poor, 2 * PRICE]);
      for (const table of ['public.riders', 'rehearsal.riders_before']) {
        await db.query(`UPDATE ${table} SET salary = 50000000 WHERE id = (SELECT id FROM riders WHERE team_id = $1 AND NOT is_retired AND NOT COALESCE(is_academy, false)
          AND contract_end_season > 6 AND salary > 0 AND id <> ALL($2::uuid[]) ORDER BY id LIMIT 1)`, [poor, leaving]);
      }
    });
    await open('poor', sold, SUNDAY, poor);
  }
  for (const rider of plain.slice(0, PLAIN)) await open('plain', rider, SUNDAY);
  // For the pause: a rider nobody has on auction.
  if (spare) await db.query("INSERT INTO rehearsal.auction_cases VALUES ('spare', NULL, $1, $2, NULL)", [spare.id, spare.team_id]);
  await db.query(`CREATE TABLE rehearsal.auctions_before AS SELECT * FROM auctions WHERE status IN ${OPEN}`);

  // Fewer kinds or fewer auctions than planned would make the rest green without a proof.
  const found = new Set((await db.query('SELECT kind FROM rehearsal.auction_cases')).map(({ kind }) => kind));
  result('B02', [...KINDS, 'spare'].filter((kind) => !found.has(kind)).length + await db.count(`SELECT (count(*) < ${AT_LEAST_OPEN})::int FROM rehearsal.auctions_before`));
}

export async function blocked(db, supabase) {
  const { advanceSeasonCutover } = await import('/app/backend/lib/seasonTransition.js');
  const answer = await advanceSeasonCutover({ supabase, now: new Date() });
  console.log('answer', answer);
  const closed = await db.count(`SELECT (count(*) <> 1)::int FROM seasons WHERE id = '${S6}' AND status = 'active'`);
  result('B01', answer?.status === 'waiting' && String(answer.blockers) === 'auctions' && !closed ? 0 : 1);
}

const TOLD = `EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = t.user_id AND n.metadata::text LIKE '%seasonWageWarning%')`;

export async function warn(db, supabase) {
  const { runSeasonWageWarning } = await import('/app/backend/lib/seasonWageWarning8875.ts');
  const answer = await runSeasonWageWarning({ supabase, now: new Date() });
  console.log('answer', answer);
  const missed = await db.count(`SELECT count(*) FROM rehearsal.auction_cases c JOIN teams t ON t.id = c.winner_id WHERE c.kind = 'poor' AND NOT ${TOLD}`);
  result('B03', answer.ran ? answer.errors.length + missed : 1);
}

const auctionsNow = (db) => db.query('SELECT id, status, calculated_end, current_price, current_bidder_id FROM auctions ORDER BY id').then((rows) => JSON.stringify(rows));
const settleAt = async (supabase, now) => {
  const { finalizeExpiredAuctions } = await import('/app/backend/lib/auctionFinalization.js');
  return finalizeExpiredAuctions({ supabase, now: new Date(now), notifyTeamOwner: async () => {}, onError: ({ auctionId, error }) => console.error('settle', auctionId, error) });
};
const oneOf = async (db, kind) => (await db.query('SELECT * FROM rehearsal.auction_cases WHERE kind = $1', [kind]))[0] ?? (() => { throw new Error(`no ${kind}`); })();

export async function pause(db, supabase) {
  const [own, spare] = [await oneOf(db, 'own'), await oneOf(db, 'spare')];
  const answers = [
    await bid(supabase, own.auction_id, own.winner_id, 2 * PRICE),
    (await supabase.from('auction_proxy_bids').insert({ auction_id: own.auction_id, team_id: own.winner_id, max_amount: 2 * PRICE })).error,
    (await supabase.from('auctions').insert(newAuction(spare.rider_id, spare.team_id, SUNDAY))).error,
  ];
  // Refused for another reason proves nothing about the pause.
  result('B04', answers.filter((error) => !String(error?.message ?? '').includes(PAUSED)).length);
  const before = await auctionsNow(db);
  const settled = await settleAt(supabase, '2026-12-26T16:06:00Z');
  result('B05', settled.filter(({ code }) => code !== PAUSED).length + (settled.length ? 0 : 1) + (await auctionsNow(db) === before ? 0 : 1));
}

export async function opened(db, supabase) {
  const [row] = await db.query(`SELECT extract(epoch FROM ended_at - started_at)::float8 AS seconds, ended_at FROM season_auction_pauses_8875 WHERE from_season_id = '${S6}'`);
  result('T14', row?.ended_at ? 0 : 1, Math.max(0, row?.seconds ?? 0));
  // Same leader and same price. Only an end too close to the opening is moved, and then by ten minutes or more.
  result('B06', await db.count(`SELECT count(*) FROM rehearsal.auctions_before b LEFT JOIN auctions a ON a.id = b.id CROSS JOIN season_auction_pauses_8875 p
    WHERE p.from_season_id = '${S6}' AND (a.id IS NULL OR a.status NOT IN ${OPEN} OR a.current_price <> b.current_price OR a.current_bidder_id IS DISTINCT FROM b.current_bidder_id
      OR a.calculated_end < b.calculated_end OR a.calculated_end < p.ended_at + interval '10 minutes'
      OR (a.calculated_end > b.calculated_end AND b.calculated_end >= p.ended_at + interval '1 day'))`));
  result('B07', await db.count(`SELECT count(*) FROM loans l JOIN teams t ON t.id = l.team_id WHERE ${MANAGER} AND l.loan_type = 'emergency' AND NOT EXISTS (SELECT 1 FROM rehearsal.loans_before b WHERE b.id = l.id)`));
  result('B08', any(await db.count(`SELECT count(*) FROM teams t JOIN rehearsal.teams_before b ON b.id = t.id WHERE ${MANAGER} AND t.parked_at IS NULL AND t.user_id IS NOT NULL
    AND t.balance < 0 AND b.balance >= 0 AND NOT ${TOLD}`)));
  // The team that could not pay is below zero, and cannot buy until it is above again.
  const [own, poor] = [await oneOf(db, 'own'), await oneOf(db, 'poor')];
  const below = await db.count('SELECT (balance < 0)::int FROM teams WHERE id = $1', [poor.winner_id]);
  const refused = await bid(supabase, own.auction_id, poor.winner_id, 2 * PRICE);
  result('B09', (below ? 0 : 1) + (String(refused?.message ?? '').includes('market_gate_6181') ? 0 : 1));
  result('B10', any(await db.count(`SELECT count(*) FROM notifications n WHERE n.metadata::text LIKE '%emergencyLoanEscalation.messageNoLoan%'
    AND NOT EXISTS (SELECT 1 FROM rehearsal.notifications_before b WHERE b.id = n.id)`)));
}

const LEDGER = `finance_transactions f WHERE f.related_entity_id::text = a.id::text AND NOT EXISTS (SELECT 1 FROM rehearsal.finance_before x WHERE x.id = f.id)`;
const SEEDED = 'rehearsal.auctions_before b JOIN auctions a ON a.id = b.id JOIN riders r ON r.id = a.rider_id JOIN rehearsal.riders_before o ON o.id = r.id';

export async function settle(db, supabase) {
  const [{ moved }] = await db.query(`SELECT (max(a.calculated_end) FILTER (WHERE a.calculated_end > b.calculated_end))::text AS moved FROM auctions a JOIN rehearsal.auctions_before b ON b.id = a.id`);
  const results = [...(moved ? await settleAt(supabase, Date.parse(moved) + 1000) : []), ...await settleAt(supabase, ALL_CLOSED)];
  result('B11', results.filter(({ ok }) => !ok).length + await db.count(`SELECT count(*) FROM ${SEEDED} WHERE a.status IN ${OPEN}
    OR (a.status = 'completed' AND a.current_bidder_id IS NOT NULL AND a.current_bidder_id NOT IN (COALESCE(r.team_id, r.id), COALESCE(r.pending_team_id, r.id)))`)
    + await db.count(`SELECT count(*) FROM rehearsal.auction_cases c JOIN auctions a ON a.id = c.auction_id WHERE c.winner_id IS NOT NULL AND a.status <> 'completed'`));
  // Every buyer pays once and every manager who sells is paid once. An auction that sold nothing costs nobody anything.
  result('B12', await db.count(`SELECT count(*) FROM (SELECT a.status = 'completed' AND a.current_bidder_id IS NOT NULL AS sold, o.team_id AS seller, a.current_bidder_id AS buyer,
      (SELECT count(*) FROM ${LEDGER} AND f.amount < 0) AS payments,
      (SELECT count(*) FROM ${LEDGER} AND f.amount = -a.current_price AND f.team_id = a.current_bidder_id) AS paid,
      (SELECT count(*) FROM ${LEDGER} AND f.amount = a.current_price AND f.team_id = o.team_id) AS received
      FROM ${SEEDED}) x
    WHERE payments <> sold::int OR paid <> sold::int
      OR (sold AND seller <> buyer AND EXISTS (SELECT 1 FROM teams t WHERE t.id = seller AND ${MANAGER}) AND received <> 1)`));
  result('B13', await db.count(`SELECT count(*) FROM ${SEEDED} WHERE o.contract_end_season < 7 AND o.team_id IS NOT NULL AND NOT r.is_retired
    AND (CASE WHEN a.status = 'completed' AND a.current_bidder_id IS NOT NULL THEN COALESCE(r.contract_end_season, 0) < 7 ELSE r.team_id IS NOT NULL END)`));
  const outcome = async () => `${await auctionsNow(db)}${await db.count('SELECT count(*) FROM finance_transactions')}|${await db.count('SELECT sum(balance) FROM teams')}`;
  const once = await outcome();
  const again = await settleAt(supabase, ALL_CLOSED);
  result('B14', again.length + (await outcome() === once ? 0 : 1));
}

if (process.argv[1]?.endsWith('auctions.mjs')) {
  await run(async () => {
    const [db, supabase] = [await openDatabase(), await openGame()];
    const part = argument('part');
    if (part === 'supported') {
      if (!(await db.has('public.season_auction_pauses_8875'))) throw new Error('#8875 is not in the code under test');
      return;
    }
    const parts = { seed, blocked, warn, pause, opened, settle };
    if (!Object.hasOwn(parts, part)) throw new Error('part');
    await parts[part](db, supabase);
  });
}
