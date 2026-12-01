import type { Config } from "../config.js";
import type { Match } from "../model.js";
import { fetchPandaScoreMatches } from "./pandascore.js";

export type SourceResult = { matches: Match[]; source: "pandascore" };

export async function getMatches(cfg: Config): Promise<SourceResult> {
  const { matches } = await fetchPandaScoreMatches({
    token: cfg.pandascoreToken,
    teamId: cfg.pandascoreTeamId,
    teamName: cfg.teamName,
    aliases: cfg.teamAliases,
    // Les matchs terminés ne servent qu'à mettre le score sur un événement existant.
    includeRecentResults: cfg.notifyResults,
    debug: cfg.debug,
  });
  return { matches, source: "pandascore" };
}
