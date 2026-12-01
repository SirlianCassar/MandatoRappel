#!/usr/bin/env node
/**
 * Sonde PandaScore : vérifie que l'API connaît Mandatory (MDR) et ses matchs.
 * Lecture seule, aucune dépendance. Le token n'est jamais affiché.
 *
 *   PANDASCORE_TOKEN=… node scripts/pandascore-probe.mjs
 *
 * Variables optionnelles : TEAM_QUERY (défaut "Mandatory"), TEAM_ACRONYM (défaut "MDR").
 */
const TOKEN = process.env.PANDASCORE_TOKEN?.trim();
const BASE = "https://api.pandascore.co";
const TEAM_QUERY = process.env.TEAM_QUERY?.trim() || "Mandatory";
const TEAM_ACRONYM = process.env.TEAM_ACRONYM?.trim() || "MDR";

if (!TOKEN) {
  console.error("❌ PANDASCORE_TOKEN manquant.");
  process.exit(1);
}

let rateRemaining = "?";

async function api(path, params = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  rateRemaining = res.headers.get("x-rate-limit-remaining") ?? rateRemaining;
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

const paris = (iso) =>
  iso
    ? new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "medium", timeStyle: "short" })
    : "date inconnue";

function describe(m, teamId) {
  const opps = (m.opponents ?? []).map((o) => o.opponent);
  const us = opps.find((t) => t?.id === teamId);
  const them = opps.find((t) => t?.id !== teamId);
  const score = (m.results ?? []).map((r) => r.score).join("–");
  const when = paris(m.begin_at ?? m.scheduled_at);
  const comp = [m.league?.name, m.serie?.full_name, m.tournament?.name].filter(Boolean).join(" · ");
  const fmt = m.number_of_games ? `BO${m.number_of_games}` : "";
  const res = m.status === "finished" ? `  [${score}${m.winner_id ? (m.winner_id === teamId ? " ✅" : " ❌") : ""}]` : "";
  const stream = (m.streams_list ?? []).find((s) => s.main)?.raw_url ?? "";
  return `  • ${when}  ${us?.acronym ?? us?.name ?? "?"} vs ${them?.name ?? "À déterminer"}  ${fmt}  (${m.status})${res}\n      ${comp}${stream ? `\n      stream : ${stream}` : ""}\n      id=${m.id} · modifié ${paris(m.modified_at)}`;
}

async function main() {
  console.log(`🔎 Recherche de l'équipe « ${TEAM_QUERY} » / « ${TEAM_ACRONYM} »…\n`);

  const byName = await api("/valorant/teams", { "search[name]": TEAM_QUERY, per_page: 50 });
  const byAcr = await api("/valorant/teams", { "search[acronym]": TEAM_ACRONYM, per_page: 50 });
  const teams = [...new Map([...byName, ...byAcr].map((t) => [t.id, t])).values()];

  if (teams.length === 0) {
    console.log("❌ Aucune équipe trouvée. PandaScore ne semble pas couvrir MDR.");
    return;
  }
  console.log(`Équipes candidates (${teams.length}) :`);
  for (const t of teams) {
    console.log(`  - id=${t.id}  ${t.name}  [${t.acronym ?? "—"}]  ${t.location ?? ""}  slug=${t.slug}  modifiée ${paris(t.modified_at)}`);
  }

  // On privilégie l'équipe française dont l'acronyme est MDR.
  const team =
    teams.find((t) => t.acronym?.toUpperCase() === TEAM_ACRONYM.toUpperCase() && t.location === "FR") ??
    teams.find((t) => t.acronym?.toUpperCase() === TEAM_ACRONYM.toUpperCase()) ??
    teams.find((t) => t.name.toLowerCase().includes(TEAM_QUERY.toLowerCase())) ??
    teams[0];
  console.log(`\n➡️  Équipe retenue : ${team.name} (id=${team.id})`);
  if (team.players?.length) console.log(`   Roster : ${team.players.map((p) => p.name).join(", ")}`);

  const filter = { "filter[opponent_id]": team.id, per_page: 20 };
  const [upcoming, running, past] = await Promise.all([
    api("/valorant/matches/upcoming", { ...filter, sort: "begin_at" }),
    api("/valorant/matches/running", filter),
    api("/valorant/matches/past", { ...filter, sort: "-begin_at" }),
  ]);

  console.log(`\n🔴 En cours : ${running.length}`);
  for (const m of running) console.log(describe(m, team.id));
  console.log(`\n📅 À venir : ${upcoming.length}`);
  for (const m of upcoming) console.log(describe(m, team.id));
  console.log(`\n🏁 Derniers résultats : ${past.length} (10 plus récents)`);
  for (const m of past.slice(0, 10)) console.log(describe(m, team.id));

  // Ligues Challengers France connues de PandaScore (pour savoir si le tier 2 FR est couvert)
  const leagues = await api("/valorant/leagues", { "search[name]": "Challengers", per_page: 100 });
  const fr = leagues.filter((l) => /france|french|fr\b/i.test(`${l.name} ${l.slug}`));
  console.log(`\n🏆 Ligues « Challengers » : ${leagues.length} au total, dont France : ${fr.map((l) => `${l.name} (id=${l.id})`).join(", ") || "aucune"}`);
  if (fr[0]) {
    const series = await api(`/leagues/${fr[0].id}/series`, { sort: "-begin_at", per_page: 3 });
    for (const s of series) console.log(`   - ${s.full_name} : ${paris(s.begin_at)} → ${paris(s.end_at)}`);
  }

  console.log(`\nRequêtes restantes cette heure : ${rateRemaining}`);
  console.log(upcoming.length + past.length > 0 ? "\n✅ PandaScore couvre MDR." : "\n⚠️ Équipe trouvée mais aucun match : couverture à confirmer.");
}

main().catch((e) => {
  console.error(`❌ ${e.message}`);
  process.exit(1);
});
