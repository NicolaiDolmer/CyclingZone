/**
 * Loop A · Drift-monitor
 * Verificerer økonomisk konsistens og system-invarianter.
 * Kører dagligt via GitHub Actions.
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import ws from 'ws';
import fetch from 'node-fetch';
import { fetchAllPages, findOrphanIssues, findSalaryIssues } from './driftMonitorChecks.js';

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
    // salary=null (verificeret i prod 18/7: 4.322 AI-ejede uden løn vs 1.608 med).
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

    // 2. Tjek Squad Limits
    const { data: teams, error: teamsError } = await supabase
      .from('teams')
      .select('id, name, division, riders(id)')
      .eq('is_ai', false)
      .eq('is_bank', false)
      .eq('is_frozen', false);

    // #9289: en select-fejl larmer her som i de andre tjek (#3695-klassen).
    if (teamsError) {
      issues.push(`Drift-monitor kunne ikke tjekke holdstørrelser: ${teamsError.message}`);
    } else {
      const limits = { 'D1': { min: 25, max: 30 }, 'D2': { min: 20, max: 28 }, 'D3': { min: 15, max: 25 } };
      teams.forEach(t => {
        const count = t.riders.length;
        const limit = limits[t.division] || { min: 0, max: 99 };
        if (count < limit.min || count > limit.max) {
          issues.push(`Squad Limit Violation: Team ${t.name} (${t.division}) has ${count} riders (Limit: ${limit.min}-${limit.max})`);
        }
      });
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
