import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { fetchPandaScoreMatches, pickStream, pickTeam, psToMatch } from "../src/sources/pandascore.js";
import { planSync, uidFor, buildFeed } from "../src/sync.js";
import { emptyState } from "../src/state.js";
import { buildEventPayload } from "../src/format.js";
import { buildIcs, foldLine } from "../src/ics.js";
import type { Match } from "../src/model.js";

const cfg = {
  streamUrl: "https://www.twitch.tv/zerator",
  matchPageUrl: "https://valorantesports.com/fr-FR/",
  preMatchMinutes: 0,
  postMatchMinutes: 30,
  notifyResults: true,
  removeAfterMissingRuns: 3,
  teamName: "MDR",
};

const MDR_ID = 130451;

function rawPs(over: { id?: number; start?: string; status?: string; opp?: string; oppAcr?: string; scores?: [number, number]; winner?: "us" | "them"; bo?: number; streams?: any[]; oppId?: number } = {}) {
  const oppId = over.oppId ?? 999;
  return {
    id: over.id ?? 1844426,
    status: over.status ?? "not_started",
    begin_at: over.start ?? "2026-11-13T19:00:00Z",
    scheduled_at: over.start ?? "2026-11-13T19:00:00Z",
    match_type: "best_of",
    number_of_games: over.bo ?? 3,
    league: { name: "VCT" },
    serie: { full_name: "EMEA Kickoff 2027" },
    tournament: { name: "Group A" },
    // Ordre volontairement « adversaire d'abord » : le score doit être réassocié à chaque équipe.
    opponents: [
      { opponent: { id: oppId, name: over.opp ?? "Joblife", acronym: over.oppAcr ?? "JL" } },
      { opponent: { id: MDR_ID, name: "Mandatory", acronym: "MDR" } },
    ],
    results: over.scores
      ? [
          { team_id: oppId, score: over.scores[1] },
          { team_id: MDR_ID, score: over.scores[0] },
        ]
      : [
          { team_id: oppId, score: 0 },
          { team_id: MDR_ID, score: 0 },
        ],
    winner_id: over.winner === "us" ? MDR_ID : over.winner === "them" ? oppId : null,
    streams_list: over.streams ?? [{ raw_url: "https://www.twitch.tv/valorant_emea", main: true, official: true, language: "en" }],
  };
}

const NOW = DateTime.fromISO("2026-11-08T10:00:00Z", { zone: "utc" });

test("psToMatch : extrait équipe, adversaire, BO, compétition et stream", () => {
  const m = psToMatch(rawPs(), MDR_ID)!;
  assert.equal(m.id, "ps-1844426");
  assert.equal(m.team.code, "MDR");
  assert.equal(m.opponent.name, "Joblife");
  assert.equal(m.bestOf, 3);
  assert.equal(m.league, "VCT · EMEA Kickoff 2027");
  assert.equal(m.stage, "Group A");
  assert.equal(m.status, "upcoming");
  assert.equal(m.score, undefined);
  assert.equal(m.streamUrl, "https://www.twitch.tv/valorant_emea");
});

test("psToMatch : ignore adversaire inconnu, match annulé et matchs sans MDR", () => {
  const tbd = rawPs();
  tbd.opponents = [tbd.opponents[1]!];
  assert.equal(psToMatch(tbd, MDR_ID), null);
  assert.equal(psToMatch(rawPs({ status: "canceled" }), MDR_ID), null);
  assert.equal(psToMatch(rawPs(), 42), null);
});

test("psToMatch : score remis dans l'ordre MDR–adversaire", () => {
  const win = psToMatch(rawPs({ status: "finished", scores: [2, 1], winner: "us" }), MDR_ID)!;
  assert.deepEqual(win.score, { team: 2, opponent: 1 });
  assert.equal(win.outcome, "win");
  const loss = psToMatch(rawPs({ status: "finished", scores: [0, 2], winner: "them" }), MDR_ID)!;
  assert.deepEqual(loss.score, { team: 0, opponent: 2 });
  assert.equal(loss.outcome, "loss");
});

test("pickStream : préfère le stream officiel français", () => {
  const url = pickStream([
    { raw_url: "https://www.twitch.tv/valorant_emea", main: true, official: true, language: "en" },
    { raw_url: "https://www.twitch.tv/zerator", main: false, official: true, language: "fr" },
  ]);
  assert.equal(url, "https://www.twitch.tv/zerator");
});

test("pickTeam : acronyme exact, équipe française en priorité", () => {
  const t = pickTeam(
    [
      { id: 1, name: "Mandatory Academy", acronym: "MDRA", location: "FR" },
      { id: 2, name: "MDR Gaming", acronym: "MDR", location: "BR" },
      { id: MDR_ID, name: "Mandatory", acronym: "MDR", location: "FR" },
    ],
    "MDR",
    ["Mandatory"],
  );
  assert.equal(t?.id, MDR_ID);
});

test("fetchPandaScoreMatches : à venir + en cours + résultats récents seulement", async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer tok");
    assert.equal(url.searchParams.get("filter[opponent_id]"), String(MDR_ID));
    calls.push(url.pathname);
    let body: unknown = [];
    if (url.pathname.endsWith("/upcoming")) body = [rawPs(), rawPs({ id: 2, start: "2026-11-20T19:00:00Z", opp: "Gentle Mates", oppAcr: "M8", oppId: 5 })];
    if (url.pathname.endsWith("/past")) {
      assert.ok(url.searchParams.get("range[begin_at]")?.startsWith("2026-11-06T10:00:00"));
      body = [
        rawPs({ id: 3, start: "2026-11-07T19:00:00Z", status: "finished", scores: [2, 0], winner: "us" }),
        rawPs({ id: 4, start: "2022-05-31T20:00:00Z", status: "canceled" }),
        rawPs({ id: 5, start: "2026-10-01T19:00:00Z", status: "finished", scores: [0, 2], winner: "them" }),
      ];
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const { matches } = await fetchPandaScoreMatches({ token: "tok", teamId: MDR_ID, teamName: "MDR", aliases: [], includeRecentResults: true, now: new Date(NOW.toMillis()), fetchFn: fakeFetch });
  assert.deepEqual(matches.map((x) => x.id).sort(), ["ps-1844426", "ps-2", "ps-3"]);
  assert.deepEqual(calls.sort(), ["/valorant/matches/past", "/valorant/matches/running", "/valorant/matches/upcoming"]);
});

test("fetchPandaScoreMatches : sans résultats, aucun match passé n'est demandé", async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: URL | string) => {
    calls.push(new URL(String(input)).pathname);
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  await fetchPandaScoreMatches({ token: "tok", teamId: MDR_ID, teamName: "MDR", aliases: [], includeRecentResults: false, fetchFn: fakeFetch });
  assert.ok(!calls.some((c) => c.endsWith("/past")));
});

test("fetchPandaScoreMatches : token refusé → erreur claire, sans réessayer", async () => {
  let n = 0;
  const fakeFetch = (async () => {
    n++;
    return new Response('{"error":"Token is invalid"}', { status: 401 });
  }) as unknown as typeof fetch;
  await assert.rejects(fetchPandaScoreMatches({ token: "bad", teamId: MDR_ID, teamName: "MDR", aliases: [], includeRecentResults: false, fetchFn: fakeFetch }), /HTTP 401/);
  assert.equal(n, 2); // upcoming + running, une seule tentative chacun
});

function m(over: Partial<Match> = {}): Match {
  return { ...psToMatch(rawPs(), MDR_ID)!, ...over };
}

test("planSync : premier lancement → création + récapitulatif unique", () => {
  const plan = planSync({ matches: [m(), m({ id: "2", startUtcIso: "2026-11-20T19:00:00.000Z" })], state: emptyState(), freshState: true, now: NOW, cfg, canDetectRemovals: true });
  assert.equal(plan.stats.created, 2);
  assert.equal(plan.notices.length, 1);
  assert.equal(plan.notices[0]!.kind, "digest");
});

test("planSync : run suivant sans changement → aucune action, aucune notif", () => {
  const first = planSync({ matches: [m()], state: emptyState(), freshState: true, now: NOW, cfg, canDetectRemovals: true });
  // Même le lendemain : les rappels ne dépendent plus du jour d'exécution.
  const second = planSync({ matches: [m()], state: first.nextState, freshState: false, now: NOW.plus({ days: 1 }), cfg, canDetectRemovals: true });
  assert.equal(second.actions.length, 0);
  assert.equal(second.notices.length, 0);
});

test("planSync : nouveau match → notif détaillée", () => {
  const plan = planSync({ matches: [m()], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true });
  assert.equal(plan.notices[0]!.kind, "new");
  assert.match(plan.notices[0]!.title, /MDR vs Joblife/);
  assert.match(plan.notices[0]!.body, /BO3/);
});

test("planSync : match déplacé → mise à jour + notif « déplacé »", () => {
  const first = planSync({ matches: [m()], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true });
  const moved = planSync({ matches: [m({ startUtcIso: "2026-11-14T17:00:00.000Z" })], state: first.nextState, freshState: false, now: NOW, cfg, canDetectRemovals: true });
  assert.equal(moved.stats.updated, 1);
  assert.equal(moved.notices[0]!.kind, "rescheduled");
  assert.match(moved.notices[0]!.body, /→/);
});

test("planSync : résultat notifié une seule fois, titre avec score", () => {
  const first = planSync({ matches: [m()], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true });
  const done = m({ status: "completed", score: { team: 2, opponent: 0 }, outcome: "win" });
  const later = NOW.plus({ days: 6 });
  const r1 = planSync({ matches: [done], state: first.nextState, freshState: false, now: later, cfg, canDetectRemovals: true });
  assert.equal(r1.notices[0]!.kind, "result");
  assert.ok(r1.actions[0]!.type === "put" && r1.actions[0]!.payload.summary.startsWith("✅ MDR 2–0"));
  const r2 = planSync({ matches: [done], state: r1.nextState, freshState: false, now: later, cfg, canDetectRemovals: true });
  assert.equal(r2.notices.length, 0);
});

test("planSync : match disparu supprimé seulement après 3 runs", () => {
  let st = planSync({ matches: [m()], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true }).nextState;
  for (let i = 1; i <= 2; i++) {
    const p = planSync({ matches: [], state: st, freshState: false, now: NOW, cfg, canDetectRemovals: true });
    assert.equal(p.actions.length, 0);
    st = p.nextState;
  }
  const p3 = planSync({ matches: [], state: st, freshState: false, now: NOW, cfg, canDetectRemovals: true });
  assert.deepEqual(p3.actions, [{ type: "delete", uid: uidFor("ps-1844426") }]);
  assert.equal(p3.notices[0]!.kind, "removed");
});

test("planSync : sans détection des retraits, jamais de suppression", () => {
  let st = planSync({ matches: [m()], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true }).nextState;
  for (let i = 0; i < 5; i++) st = planSync({ matches: [], state: st, freshState: false, now: NOW, cfg, canDetectRemovals: false }).nextState;
  assert.ok(Object.keys(st.events).length === 1);
});

test("planSync : passage à PandaScore sans doublon (même heure + même adversaire)", () => {
  const first = planSync({ matches: [m({ id: "113000000000001" })], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true });
  const p = planSync({ matches: [m({ opponent: { name: "JL", code: "JL" } })], state: first.nextState, freshState: false, now: NOW, cfg, canDetectRemovals: true });
  assert.equal(p.stats.created, 0);
});

test("planSync : on ne crée pas d'événement pour un match passé", () => {
  const p = planSync({ matches: [m({ startUtcIso: "2026-11-01T19:00:00.000Z", status: "completed" })], state: emptyState(), freshState: false, now: NOW, cfg, canDetectRemovals: true });
  assert.equal(p.actions.length, 0);
});

test("format : événement lisible et horaires", () => {
  const p = buildEventPayload(m(), cfg);
  assert.equal(p.summary, "MDR vs Joblife");
  assert.equal(p.location, "VCT · EMEA Kickoff 2027 · Group A · BO3");
  assert.equal(p.url, "https://www.twitch.tv/valorant_emea");
  assert.equal(p.startUtcIso, "2026-11-13T19:00:00.000Z"); // pile à l'heure du match
  assert.equal(p.endUtcIso, "2026-11-13T22:00:00.000Z"); // BO3 ≈ 2h30 + 30 min
  assert.match(p.description, /Début officiel : ven\. 13 nov\.? · 20:00/);
  assert.match(p.description, /Adversaire : Joblife \(JL\)/);
});

test("ics : lignes pliées à 75 octets sans casser l'UTF-8", () => {
  const folded = foldLine("DESCRIPTION:" + "é".repeat(100));
  for (const line of folded.split("\r\n")) assert.ok(Buffer.byteLength(line, "utf8") <= 75);
  assert.equal(folded.split("\r\n").map((l, i) => (i ? l.slice(1) : l)).join(""), "DESCRIPTION:" + "é".repeat(100));
  const ics = buildIcs({ uid: "mdr2-1", dtstampUtcIso: NOW.toISO()!, payload: buildEventPayload(m(), cfg) });
  assert.equal((ics.match(/BEGIN:VALARM/g) ?? []).length, 2);
  assert.match(ics, /TRIGGER;VALUE=DATE-TIME:20261112T190000Z/); // la veille
  assert.match(ics, /TRIGGER;VALUE=DATE-TIME:20261113T184500Z/); // 15 min avant
});

test("feed : prochain match en tête", () => {
  const feed = buildFeed([m({ id: "2", startUtcIso: "2026-11-20T19:00:00.000Z" }), m()], NOW);
  assert.equal(feed.next?.id, "ps-1844426");
  assert.equal(feed.upcoming.length, 2);
});
