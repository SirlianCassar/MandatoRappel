/** Modèle de match (source : PandaScore). */

export type MatchStatus = "upcoming" | "live" | "completed";

export type TeamInfo = {
  name: string; // ex: "Joblife"
  code: string; // ex: "JL" (peut être égal au nom si inconnu)
  record?: { wins: number; losses: number };
};

export type Match = {
  /** Identifiant stable du match (ex. "ps-1844426"). */
  id: string;
  source: "pandascore";
  startUtcIso: string;
  status: MatchStatus;
  bestOf?: number;
  league: string; // ex: "VCT · EMEA Kickoff: Europe - Qualifier 2027"
  stage?: string; // ex: "Group A", "Playoffs"
  team: TeamInfo; // l'équipe suivie (MDR)
  opponent: TeamInfo;
  /** Score en manches (maps) gagnées, si le match a commencé. */
  score?: { team: number; opponent: number };
  outcome?: "win" | "loss";
  /** Stream propre au match (sinon STREAM_URL). */
  streamUrl?: string;
};

export function isUnknownTeam(t: { name?: string; code?: string } | undefined): boolean {
  if (!t) return true;
  const values = [t.name, t.code].map((v) => (v ?? "").trim().toLowerCase());
  return values.every((v) => v.length === 0 || v === "tbd" || v === "tba" || v === "?");
}

/** Normalise un texte pour les comparaisons (accents, casse, séparateurs). */
export function norm(s: string | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
