/**
 * Loop A · Drift-monitor
 * Verificerer økonomisk konsistens og system-invarianter.
 * Kører dagligt via GitHub Actions.
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import ws from 'ws';
import fetch from 'node-fetch';
import { fetchAllPages, findOrphanIssues, findSalaryIssues, findSquadSizeIssues } from './driftMonitorChecks.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  {
    realtime: { transport: ws },
  }
);

async function runAudit() {
  console.log('=== Starting Drift Monitor Audit ===');
  const issues = [];

  try {
    // 1. Tjek Salary-invarianter (#2594): løn er FROSSEN ved signering og re-prises
    // kun ved forlængelse, så en formel-sammenligning mod live-værdier ville flagge
    // enhver trænet rytter. Invarianterne der SKAL holde: (a) alle ejede ryttere har
    // salary != null (#1309), (b) ingen løn over runaway-loftet (SALARY_RUNAWAY_CEILING, #9289).
    //
    // #2674: der findes ingen check_salary_drift-RPC i databasen (aldrig oprettet
    // post-#2594) — JS-checket nedenfor er eneste vej (billigt, intet SQL at
    // vedligeholde). Scope: KUN menneske-ejede ryttere (owner_is_ai=false) —
    // #1309-invarianten gælder manager-signeringer; AI-/bank-ejede har legitimt
    // salary=null (verificeret i prod 18/7; tal holdes privat, AGENTS 17).
    // #9289 (14/12): loftet følger løn-formlen (SALARY_RATE_PRODUCTION, #3989), og
    // ALLE rækker hentes side for side (før så vagten kun de første 1.000).
    try {
      const riders = await fetchAllPages(() => supabase
        .from('riders')
        .select('id, firstname, lastname, salary')
        .not('team_id', 'is', null)
        .eq('owner_is_ai', false)
        .order('id'));
      issues.push(...findSalaryIssues(riders));
    } catch (err) {
      issues.push(`Drift-monitor kunne ikke tjekke løn: ${err.message}`);
    }

    // 2. Tjek holdstørrelser (#9289). Hold og ryttere hentes hver for sig: riders har
    // flere fremmednøgler til teams, så en indlejret riders(id) afvises af PostgREST.
    // Test-hold og parkerede hold tælles ikke med. Ryttere på vej til et andet hold hentes
    // med, uanset hvem der ejer dem nu (en AI-ejet rytter kan være på vej til en manager).
    try {
      const teams = await fetchAllPages(() => supabase
        .from('teams')
        .select('id')
        .eq('is_ai', false)
        .eq('is_bank', false)
        .eq('is_test_account', false)
        .is('parked_at', null)
        .order('id'));
      const squadRiders = await fetchAllPages(() => supabase
        .from('riders')
        .select('id, team_id, pending_team_id, squad, is_retired')
        .or('team_id.not.is.null,pending_team_id.not.is.null')
        .order('id'));
      if (teams.length === 0) throw new Error('ingen aktive managerhold fundet');
      if (squadRiders.length === 0) throw new Error('ingen ryttere på hold fundet');
      // Ryttere, sæsonskiftet selv har rykket op, må bringe et hold over 30 (ejer 16/12).
      const promotions = await fetchAllPages(() => supabase
        .from('academy_graduation')
        .select('id, rider_id, team_id, to_squad')
        .eq('automatic', true)
        .eq('status', 'promoted')
        .order('id'));
      issues.push(...findSquadSizeIssues(teams, squadRiders, promotions));
    } catch (err) {
      issues.push(`Drift-monitor kunne ikke tjekke holdstørrelser: ${err.message}`);
    }

    // 3. Tjek forældreløse ryttere
    // #3695: en select-fejl her skal larme, ikke forsvinde — en tidligere
    // version selectede en ikke-eksisterende kolonne og blev 400'et tavst,
    // så monitoren rapporterede nul forældreløse ryttere uanset virkeligheden.
    // #9289: begge lister hentes side for side (1.000-loftet).
    try {
      const orphanRiders = await fetchAllPages(() => supabase
        .from('riders')
        .select('id, firstname, lastname, team_id')
        .not('team_id', 'is', null)
        .order('id'));
      const allTeams = await fetchAllPages(() => supabase.from('teams').select('id').order('id'));
      issues.push(...findOrphanIssues(orphanRiders, allTeams.map(t => t.id)));
    } catch (err) {
      issues.push(`Drift-monitor kunne ikke tjekke forældreløse ryttere: ${err.message}`);
    }

    // Rapportér resultater
    if (issues.length > 0) {
      console.error('❌ Drift detected:');
      issues.forEach(msg => console.error(` - ${msg}`));
      
      // Discord Notifikation
      if (process.env.DISCORD_WEBHOOK_URL) {
        const message = {
          embeds: [{
            title: "🚨 DRIFT DETECTED - CyclingZone Audit",
            description: issues.map(i => `• ${i}`).join('\n'),
            color: 16711680, // Rød
            timestamp: new Date().toISOString()
          }]
        };
        await fetch(process.env.DISCORD_WEBHOOK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(message)
        });
      }
      
      process.exit(1);
    } else {
      console.log('✅ No drift detected. System is consistent.');
    }

  } catch (err) {
    console.error('Fatal error during audit:', err);
    process.exit(1);
  }
}

runAudit();
