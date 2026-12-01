/**
 * Source des matchs : API PandaScore (https://developers.pandascore.co), plan gratuit.
 *
 * Seuls les matchs à venir et en cours sont importés. Les matchs terminés des dernières
 * RESULTS_LOOKBACK_HOURS heures sont aussi lus, uniquement pour mettre à jour le score
 * d'un match déjà présent dans le calendrier : planSync ne crée jamais d'événement pour un match passé.
 */
import type { Match, MatchStatus, TeamInfo } from "../model.js";
import { isUnknownTeam, norm } from "../model.js";

const API_BASE = process.env.PANDASCORE_API_BASE?.trim() || "https://api.pandascore.co";
const RESULTS_LOOKBACK_HOURS = 48;

type FetchLike = typeof fetch;

export class SourceError extends Error {}

async function getJson(fetchFn: FetchLike, token: string, path: string, params: Record<string, string | number>): Promise<any> {
  const url = new URL(path, API_BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchFn(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "MandatoRappel/3.0" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new SourceError(`PandaScore ${path} → HTTP ${res.status} ${body.slice(0, 200)}`);
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      // 4xx (hors 429) : token invalide, mauvais paramètre… inutile de réessayer.
      if (e instanceof SourceError && /HTTP 4(?!29)/.test(e.message)) break;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new SourceError(String(lastErr));
}

export type PsTeam = { id: number; name: string; acronym: string | null; location: string | null };

/** Choisit l'équipe suivie parmi les résultats de recherche (acronyme exact, de préférence française). */
export function pickTeam(candidates: PsTeam[], teamName: string, aliases: string[]): PsTeam | undefined {
  const wanted = [teamName, ...aliases].map(norm).filter(Boolean);
  const hits = candidates.filter((t) => wanted.includes(norm(t.acronym ?? "")) || wanted.includes(norm(t.name)));
  return hits.find((t) => t.location === "FR") ?? hits[0];
}

async function resolveTeamId(fetchFn: FetchLike, token: string, teamName: string, aliases: string[]): Promise<number> {
  const seen = new Map<number, PsTeam>();
  for (const q of [teamName, ...aliases]) {
    for (const field of ["acronym", "name"]) {
      const list: PsTeam[] = await getJson(fetchFn, token, "/valorant/teams", { [`search[${field}]`]: q, per_page: 50 });
      for (const t of list) seen.set(t.id, t);
    }
    const team = pickTeam([...seen.values()], teamName, aliases);
    if (team) return team.id;
  }
  throw new SourceError(`Équipe « ${teamName} » introuvable sur PandaScore. Renseigne PANDASCORE_TEAM_ID.`);
}

function mapStatus(s: unknown): MatchStatus | null {
  switch (String(s ?? "")) {
    case "not_started":
    case "postponed":
      return "upcoming";
    case "running":
      return "live";
    case "finished":
      return "completed";
    default:
      return null; // canceled ou inconnu : le match disparaît (et sera retiré du calendrier)
  }
}

function mapTeam(t: any): TeamInfo {
  const name = String(t?.name ?? "").trim();
  const code = String(t?.acronym ?? "").trim();
  return { name: name || code, code: code || name };
}

/** Stream à afficher : officiel en français, sinon principal, sinon officiel quelconque. */
export function pickStream(streams: any[] | undefined): string | undefined {
  const list = Array.isArray(streams) ? streams.filter((s) => s?.raw_url) : [];
  const pick =
    list.find((s) => s.language === "fr" && s.official) ??
    list.find((s) => s.language === "fr") ??
    list.find((s) => s.main) ??
    list.find((s) => s.official) ??
    list[0];
  return pick?.raw_url;
}

/** Convertit un match PandaScore en Match (ou null s'il n'est pas exploitable). */
export function psToMatch(raw: any, teamId: number): Match | null {
  if (!raw || raw.id == null) return null;
  const status = mapStatus(raw.status);
  if (!status) return null;

  const start = new Date(raw.begin_at ?? raw.scheduled_at ?? "");
  if (Number.isNaN(start.getTime())) return null;

  const opps: any[] = (raw.opponents ?? []).map((o: any) => o?.opponent).filter(Boolean);
  const us = opps.find((t) => t.id === teamId);
  const them = opps.find((t) => t.id !== teamId);
  if (!us) return null;
  const opponent = mapTeam(them);
  if (!them || isUnknownTeam(opponent)) return null; // adversaire pas encore connu

  // Le tableau results n'est pas dans un ordre garanti : on associe chaque score à son équipe.
  const scoreOf = (id: number) => (raw.results ?? []).find((r: any) => r?.team_id === id)?.score;
  const sUs = scoreOf(us.id);
  const sThem = scoreOf(them.id);
  const score = status !== "upcoming" && Number.isFinite(sUs) && Number.isFinite(sThem) ? { team: Number(sUs), opponent: Number(sThem) } : undefined;

  let outcome: Match["outcome"];
  if (status === "completed") {
    if (raw.winner_id === us.id) outcome = "win";
    else if (raw.winner_id === them.id) outcome = "loss";
    else if (score && score.team !== score.opponent) outcome = score.team > score.opponent ? "win" : "loss";
  }

  const leagueName = String(raw.league?.name ?? "").trim();
  const serie = String(raw.serie?.full_name ?? raw.serie?.name ?? "").trim();
  const league = [leagueName, serie].filter(Boolean).join(" · ") || "Valorant";
  const bestOf = raw.match_type === "best_of" && Number(raw.number_of_games) > 0 ? Number(raw.number_of_games) : undefined;

  return {
    id: `ps-${raw.id}`,
    source: "pandascore",
    startUtcIso: start.toISOString(),
    status,
    bestOf,
    league,
    stage: String(raw.tournament?.name ?? "").trim() || undefined,
    team: mapTeam(us),
    opponent,
    score,
    outcome,
    streamUrl: pickStream(raw.streams_list),
  };
}

export async function fetchPandaScoreMatches(params: {
  token: string;
  teamId?: number;
  teamName: string;
  aliases: string[];
  includeRecentResults: boolean;
  now?: Date;
  debug?: boolean;
  fetchFn?: FetchLike;
}): Promise<{ matches: Match[]; teamId: number }> {
  const fetchFn = params.fetchFn ?? fetch;
  const { token } = params;
  const teamId = params.teamId ?? (await resolveTeamId(fetchFn, token, params.teamName, params.aliases));
  if (params.debug) console.log(`[DEBUG] Équipe PandaScore : id=${teamId}`);

  const filter = { "filter[opponent_id]": teamId, per_page: 50 };
  const now = params.now ?? new Date();
  const since = new Date(now.getTime() - RESULTS_LOOKBACK_HOURS * 3600_000).toISOString();

  const [upcoming, running, recent] = await Promise.all([
    getJson(fetchFn, token, "/valorant/matches/upcoming", { ...filter, sort: "begin_at" }),
    getJson(fetchFn, token, "/valorant/matches/running", filter),
    params.includeRecentResults
      ? getJson(fetchFn, token, "/valorant/matches/past", { ...filter, "range[begin_at]": `${since},${now.toISOString()}`, sort: "-begin_at" })
      : Promise.resolve([]),
  ]);
  for (const [name, list] of [["upcoming", upcoming], ["running", running], ["past", recent]] as const) {
    if (!Array.isArray(list)) throw new SourceError(`PandaScore ${name} : format inattendu`);
  }

  const seen = new Set<string>();
  const matches: Match[] = [];
  for (const raw of [...running, ...upcoming, ...recent]) {
    const m = psToMatch(raw, teamId);
    if (!m || seen.has(m.id)) continue;
    // Garde-fou : un match « terminé » plus ancien que la fenêtre n'est jamais pris.
    if (m.status === "completed" && Date.parse(m.startUtcIso) < Date.parse(since)) continue;
    seen.add(m.id);
    matches.push(m);
  }
  if (params.debug) console.log(`[DEBUG] Brut : ${upcoming.length} à venir, ${running.length} en cours, ${recent.length} récents → ${matches.length} retenus`);
  return { matches, teamId };
}
