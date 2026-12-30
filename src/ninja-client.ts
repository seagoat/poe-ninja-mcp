import { DiskTtlCache, PoliteHttpClient } from './cache.js';
import type {
  DiscoverBuildPreset,
  DiscoveredBuildGuide,
  GameId,
  NinjaLeagueInfo,
  NinjaLeagueMetaOverview,
  NinjaMetaStatEntry
} from './types.js';

const INDEX_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const DISCOVER_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const POBB_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePopularityScore(metric: string | null): number {
  if (!metric) return 0;
  const m = metric.trim().toLowerCase().match(/^([\d.]+)\s*([km])?$/);
  if (!m) return 0;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return 0;
  if (m[2] === 'm') return Math.round(num * 1_000_000);
  if (m[2] === 'k') return Math.round(num * 1_000);
  return Math.round(num);
}

export function normalizePobbInRawUrl(pobbInUrlOrId: string): string {
  const clean = pobbInUrlOrId.trim().replace(/\/+$/, '');
  const userMatch = clean.match(/pobb\.in\/u\/([^/]+)\/([A-Za-z0-9_-]+)/i);
  if (userMatch) {
    return `https://pobb.in/u/${userMatch[1]}/${userMatch[2]}/raw`;
  }
  const idMatch = clean.match(/pobb\.in\/([A-Za-z0-9_-]+)/i);
  if (idMatch) {
    return `https://pobb.in/${idMatch[1]}/raw`;
  }
  if (/^https?:\/\//i.test(clean)) {
    return clean.endsWith('/raw') ? clean : `${clean}/raw`;
  }
  return `https://pobb.in/${clean}/raw`;
}

interface RawIndexState {
  economyLeagues?: Array<{
    name?: string;
    url?: string;
    displayName?: string;
    hardcore?: boolean;
    isPrivate?: boolean;
  }>;
  buildLeagues?: Array<{
    name?: string;
    url?: string;
    displayName?: string;
    hardcore?: boolean;
    isPrivate?: boolean;
  }>;
}

interface RawBuildIndexState {
  leagueBuilds?: Array<{
    leagueName?: string;
    leagueUrl?: string;
    total?: number;
    status?: number;
    category?: number;
    hardcore?: boolean;
    statistics?: Array<{
      class?: string;
      skill?: string;
      percentage?: number;
      trend?: number;
    }>;
  }>;
}

const CHASE_UNIQUE_TERMS = ['mageblood', 'headhunter', 'mirror', 'original sin', 'nimis', 'temporalis', 'astramentis'];

/**
 * Parse a query string that may contain inline `!term` negations
 * (e.g. `spark !mageblood !headhunter`) into positive include tokens and
 * normalized lowercase exclude terms.
 */
export function parseDiscoverQuery(
  skillQuery?: string,
  explicitExclude?: string[]
): { includeTokens: string[]; excludeTerms: string[] } {
  const includeTokens: string[] = [];
  const excludeTerms: string[] = [];

  if (skillQuery?.trim()) {
    const rawParts = skillQuery
      .trim()
      .split(/[\s,/|+]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const part of rawParts) {
      if (part.startsWith('!') && part.length > 2) {
        excludeTerms.push(part.slice(1).toLowerCase());
      } else if (!part.startsWith('!') && part.length >= 2) {
        includeTokens.push(part.toLowerCase());
      }
    }
  }
  for (const ex of explicitExclude ?? []) {
    const clean = ex.trim().replace(/^!+/, '').toLowerCase();
    if (clean.length >= 2 && !excludeTerms.includes(clean)) {
      excludeTerms.push(clean);
    }
  }
  return { includeTokens, excludeTerms };
}

function guideHaystack(g: DiscoveredBuildGuide): string {
  return `${g.title} ${g.tags.join(' ')} ${g.author ?? ''}`.toLowerCase();
}

function presetBonus(g: DiscoveredBuildGuide, preset?: DiscoverBuildPreset | null): number {
  if (!preset) return 0;
  const hay = guideHaystack(g);
  switch (preset) {
    case 'league_start': {
      let score = 0;
      if (/\b(?:league\s*start|starter|budget|zero\s*to\s*hero|leveling|ssf|cheap|low\s*budget)\b/i.test(hay)) {
        score += 10000;
      }
      if (CHASE_UNIQUE_TERMS.some((t) => hay.includes(t))) score -= 20000;
      return score;
    }
    case 'boss_killer': {
      let score = 0;
      if (/\b(?:boss|uber|pinnacle|single\s*target|arbiter|maven|shaper|elder|sirus|bosser)\b/i.test(hay)) {
        score += 10000;
      }
      return score;
    }
    case 'hc_tank': {
      let score = 0;
      if (/\b(?:hc|hardcore)\b/i.test(hay)) score += 10000;
      if (/\b(?:tank|tanky|immortal|facetank|defensive|survivable)\b/i.test(hay)) score += 8000;
      if (/\b(?:block|max\s*hit|armour|es\s*stack)\b/i.test(hay)) score += 5000;
      if (/\bssf\b/i.test(hay)) score += 3000;
      if (/\bglass\s*cannon\b/i.test(hay)) score -= 8000;
      return score;
    }
    case 'sleeper': {
      // Off-meta high-value: exclude mega-chase items and favor mid-popularity verified guides
      let score = 0;
      if (CHASE_UNIQUE_TERMS.some((t) => hay.includes(t))) score -= 20000;
      if (/\b(?:budget|starter|ssf|all[\s-]*content|endgame)\b/i.test(hay)) score += 3000;
      // Sweet spot: solid popularity without being an over-saturated top-1 meta magnet
      if (g.popularityScore > 0 && g.popularityScore < 50000) score += 5000;
      return score;
    }
    default:
      return 0;
  }
}

export function filterAndRankDiscoveredGuides(
  guides: DiscoveredBuildGuide[],
  opts: {
    skillQuery?: string;
    exclude?: string[];
    preset?: DiscoverBuildPreset;
    onlyWithPobbIn?: boolean;
    limit?: number;
  }
): {
  guides: DiscoveredBuildGuide[];
  fallbackUsed: 'ascendancy_top' | null;
  appliedExclude: string[];
  appliedPreset: DiscoverBuildPreset | null;
} {
  const onlyPobb = opts.onlyWithPobbIn !== false;
  const { includeTokens, excludeTerms } = parseDiscoverQuery(opts.skillQuery, opts.exclude);
  const preset = opts.preset ?? null;

  // For league_start / sleeper, auto-exclude explicit Mageblood / Headhunter / Mirror chase guides
  const effectiveExclude = [...excludeTerms];
  if (preset === 'league_start' || preset === 'sleeper') {
    for (const term of ['mageblood', 'headhunter', 'mirror']) {
      if (!effectiveExclude.includes(term)) effectiveExclude.push(term);
    }
  }

  let baseList = onlyPobb ? guides.filter((g) => Boolean(g.pobbInUrl)) : [...guides];
  if (effectiveExclude.length > 0) {
    baseList = baseList.filter((g) => {
      const hay = guideHaystack(g);
      return !effectiveExclude.some((term) => hay.includes(term));
    });
  }

  let filtered = baseList;
  let fallbackUsed: 'ascendancy_top' | null = null;

  if (includeTokens.length > 0) {
    const exactMatches = baseList.filter((g) => {
      const hay = guideHaystack(g);
      return includeTokens.every((t) => hay.includes(t));
    });
    if (exactMatches.length > 0) {
      filtered = exactMatches;
    } else if (includeTokens.length > 1) {
      const partial = baseList.filter((g) => {
        const hay = `${g.title} ${g.tags.join(' ')}`.toLowerCase();
        return includeTokens.some((t) => hay.includes(t));
      });
      if (partial.length > 0) {
        filtered = partial;
      } else {
        filtered = baseList;
        fallbackUsed = 'ascendancy_top';
      }
    } else if (baseList.length > 0) {
      filtered = baseList;
      fallbackUsed = 'ascendancy_top';
    }
  }

  filtered.sort((a, b) => {
    if (Boolean(a.pobbInUrl) !== Boolean(b.pobbInUrl)) return a.pobbInUrl ? -1 : 1;
    const pa = presetBonus(a, preset);
    const pb = presetBonus(b, preset);
    if (pa !== pb) return pb - pa;
    if (preset === 'sleeper') {
      // Among equal preset tier, prefer mid-tier popularity over mega-meta outliers
      return a.popularityScore - b.popularityScore;
    }
    return b.popularityScore - a.popularityScore;
  });

  return {
    guides: filtered.slice(0, Math.min(Math.max(opts.limit ?? 12, 1), 40)),
    fallbackUsed,
    appliedExclude: effectiveExclude,
    appliedPreset: preset
  };
}

export class NinjaPublicClient {
  constructor(
    private readonly cache: DiskTtlCache,
    private readonly http: PoliteHttpClient
  ) {}

  async getIndexState(
    game: GameId,
    forceRefresh = false
  ): Promise<{
    game: GameId;
    fetchedAt: string;
    fromCache: boolean;
    economyLeagues: NinjaLeagueInfo[];
    buildLeagues: NinjaLeagueInfo[];
  }> {
    const cacheKey = `ninja_index_${game}`;
    if (!forceRefresh) {
      const cached = this.cache.get<RawIndexState>(cacheKey);
      if (cached.hit && cached.entry) {
        return {
          game,
          fetchedAt: cached.entry.fetchedAt,
          fromCache: true,
          economyLeagues: this.normalizeLeagues(cached.entry.data.economyLeagues),
          buildLeagues: this.normalizeLeagues(cached.entry.data.buildLeagues)
        };
      }
    }

    const url = `https://poe.ninja/${game}/api/data/index-state`;
    try {
      const res = await this.http.getText(url, 'application/json');
      if (res.status !== 200) {
        throw new Error(`poe.ninja index-state returned HTTP ${res.status}`);
      }
      const parsed = JSON.parse(res.text) as RawIndexState;
      const entry = this.cache.set(cacheKey, parsed, INDEX_TTL_MS);
      return {
        game,
        fetchedAt: entry.fetchedAt,
        fromCache: false,
        economyLeagues: this.normalizeLeagues(parsed.economyLeagues),
        buildLeagues: this.normalizeLeagues(parsed.buildLeagues)
      };
    } catch (err) {
      const stale = this.cache.get<RawIndexState>(cacheKey, true);
      if (stale.hit && stale.entry) {
        return {
          game,
          fetchedAt: stale.entry.fetchedAt,
          fromCache: true,
          economyLeagues: this.normalizeLeagues(stale.entry.data.economyLeagues),
          buildLeagues: this.normalizeLeagues(stale.entry.data.buildLeagues)
        };
      }
      throw err;
    }
  }

  async getMetaOverviews(opts: {
    game: GameId;
    league?: string;
    ascendancy?: string;
    includeHardcoreAndSsf?: boolean;
    forceRefresh?: boolean;
  }): Promise<NinjaLeagueMetaOverview[]> {
    const cacheKey = `ninja_build_index_${opts.game}`;
    let raw: RawBuildIndexState;
    let fetchedAt: string;
    let fromCache = false;

    if (!opts.forceRefresh) {
      const cached = this.cache.get<RawBuildIndexState>(cacheKey);
      if (cached.hit && cached.entry) {
        raw = cached.entry.data;
        fetchedAt = cached.entry.fetchedAt;
        fromCache = true;
      } else {
        const fresh = await this.fetchBuildIndexState(opts.game, cacheKey);
        raw = fresh.data;
        fetchedAt = fresh.fetchedAt;
      }
    } else {
      const fresh = await this.fetchBuildIndexState(opts.game, cacheKey);
      raw = fresh.data;
      fetchedAt = fresh.fetchedAt;
    }

    const allLeagues = raw.leagueBuilds ?? [];
    const targetQuery = opts.league?.trim().toLowerCase();
    let matched = allLeagues;

    if (targetQuery) {
      matched = allLeagues.filter(
        (l) =>
          (l.leagueUrl ?? '').toLowerCase() === targetQuery ||
          (l.leagueName ?? '').toLowerCase() === targetQuery ||
          (opts.includeHardcoreAndSsf !== false && (l.leagueUrl ?? '').toLowerCase().startsWith(targetQuery))
      );
      if (matched.length === 0) {
        matched = allLeagues.filter((l) =>
          `${l.leagueName ?? ''} ${l.leagueUrl ?? ''}`.toLowerCase().includes(targetQuery)
        );
      }
    } else {
      // Default: pick the largest active official challenge league (category === 0, excluding private `pl*` and qualifiers).
      const isPrivateOrEvent = (l: NonNullable<RawBuildIndexState['leagueBuilds']>[number]) =>
        l.category === 2 || /^pl\d+/i.test(l.leagueUrl ?? '') || /qualifier/i.test(l.leagueUrl ?? '');
      const isStandard = (l: NonNullable<RawBuildIndexState['leagueBuilds']>[number]) =>
        ['standard', 'hardcore'].includes((l.leagueUrl ?? '').toLowerCase());

      const officialChallenge = allLeagues
        .filter((l) => l.leagueUrl && !isStandard(l) && !isPrivateOrEvent(l) && !l.hardcore)
        .sort((a, b) => Number(b.total ?? 0) - Number(a.total ?? 0));

      const activeOfficial = officialChallenge.find((l) => (l.statistics?.length ?? 0) > 0);
      if (activeOfficial?.leagueUrl) {
        const base = activeOfficial.leagueUrl.toLowerCase();
        matched =
          opts.includeHardcoreAndSsf !== false
            ? allLeagues.filter((l) => {
                const u = (l.leagueUrl ?? '').toLowerCase();
                return u === base || u === `${base}hc` || u === `${base}ssf` || u === `${base}hcssf`;
              })
            : [activeOfficial];
      } else {
        // Inter-season / archived window (e.g. PoE2 between major leagues):
        // show the largest active leagues with real statistics (sorted by player count),
        // plus the latest archived official challenge league for context.
        const withStats = allLeagues
          .filter((l) => (l.statistics?.length ?? 0) > 0 && Number(l.total ?? 0) >= 100)
          .sort((a, b) => Number(b.total ?? 0) - Number(a.total ?? 0))
          .slice(0, 3);
        const topOfficial = officialChallenge.slice(0, 1);
        matched = [...withStats, ...topOfficial].filter(
          (l, i, arr) => arr.findIndex((x) => x.leagueUrl === l.leagueUrl) === i
        );
        if (matched.length === 0) matched = allLeagues.slice(0, 4);
      }
    }

    const ascFilter = opts.ascendancy?.trim().toLowerCase();

    return matched.map((lb) => {
      const totalBuilds = Number(lb.total ?? 0);
      const isPrivate = lb.category === 2 || /^pl\d+/i.test(lb.leagueUrl ?? '');
      const isArchived = lb.status === 1 && (lb.statistics?.length ?? 0) === 0;
      const baseName = String(lb.leagueName ?? lb.leagueUrl ?? 'Unknown');
      const displayName = isPrivate
        ? `${baseName} [预热/私服]`
        : isArchived
          ? `${baseName} [上季归档 · 待新季开榜]`
          : baseName;
      const stats: NinjaMetaStatEntry[] = (lb.statistics ?? [])
        .filter((s) => !ascFilter || (s.class ?? '').toLowerCase().includes(ascFilter))
        .map((s) => {
          const pct = Number(s.percentage ?? 0);
          return {
            ascendancy: String(s.class ?? 'Unknown'),
            skill: typeof s.skill === 'string' && s.skill.trim() ? s.skill.trim() : null,
            percentage: Math.round(pct * 100) / 100,
            estimatedCount: Math.round((totalBuilds * pct) / 100),
            trend: Number(s.trend ?? 0)
          };
        });
      return {
        game: opts.game,
        leagueName: displayName,
        leagueUrl: String(lb.leagueUrl ?? ''),
        hardcore: Boolean(lb.hardcore),
        totalBuilds,
        fetchedAt,
        fromCache,
        statistics: stats
      };
    });
  }

  async fetchPobbInRaw(
    pobbInUrlOrId: string,
    forceRefresh = false
  ): Promise<{ url: string; code: string; fromCache: boolean }> {
    const rawUrl = normalizePobbInRawUrl(pobbInUrlOrId);

    const cacheKey = `pobbin_${rawUrl}`;
    if (!forceRefresh) {
      const cached = this.cache.get<string>(cacheKey);
      if (cached.hit && cached.entry) {
        return { url: rawUrl, code: cached.entry.data, fromCache: true };
      }
    }

    const res = await this.http.getText(rawUrl, 'text/plain, */*');
    if (res.status !== 200 || !res.text.trim()) {
      throw new Error(`Failed to fetch pobb.in raw PoB (${rawUrl}): HTTP ${res.status}`);
    }
    const code = res.text.trim();
    this.cache.set(cacheKey, code, POBB_TTL_MS);
    return { url: rawUrl, code, fromCache: false };
  }

  async discoverCommunityBuilds(opts: {
    game: GameId;
    ascendancy?: string;
    skillQuery?: string;
    exclude?: string[];
    preset?: DiscoverBuildPreset;
    onlyWithPobbIn?: boolean;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<{
    url: string;
    fromCache: boolean;
    fetchedAt: string;
    fallbackUsed?: 'ascendancy_top' | null;
    appliedExclude?: string[];
    appliedPreset?: DiscoverBuildPreset | null;
    guides: DiscoveredBuildGuide[];
  }> {
    const slug = opts.ascendancy
      ? opts.ascendancy
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
      : '';

    const pageUrl =
      opts.game === 'poe2'
        ? slug
          ? `https://poebuilds.cc/poe2/${slug}/`
          : 'https://poebuilds.cc/poe2/'
        : slug
          ? `https://poebuilds.cc/${slug}/`
          : 'https://poebuilds.cc/';

    const cacheKey = `poebuilds_${pageUrl}`;
    let html: string;
    let fetchedAt: string;
    let fromCache = false;

    const cached = !opts.forceRefresh ? this.cache.get<string>(cacheKey) : { hit: false, stale: false };
    if (cached.hit && cached.entry) {
      html = cached.entry.data;
      fetchedAt = cached.entry.fetchedAt;
      fromCache = true;
    } else {
      let res = await this.http.getText(pageUrl, 'text/html, */*');
      // If a PoE2 ascendancy subpage doesn't exist, fall back cleanly to /poe2/
      if (res.status !== 200 && opts.game === 'poe2' && slug) {
        res = await this.http.getText('https://poebuilds.cc/poe2/', 'text/html, */*');
      }
      if (res.status !== 200) {
        const stale = this.cache.get<string>(cacheKey, true);
        if (stale.hit && stale.entry) {
          html = stale.entry.data;
          fetchedAt = stale.entry.fetchedAt;
          fromCache = true;
        } else {
          throw new Error(`poebuilds.cc returned HTTP ${res.status} for ${pageUrl}`);
        }
      } else {
        const entry = this.cache.set(cacheKey, res.text, DISCOVER_TTL_MS);
        html = entry.data;
        fetchedAt = entry.fetchedAt;
      }
    }

    const cards = html.split('class="build-card-body"').slice(1);
    const guides: DiscoveredBuildGuide[] = [];
    const seen = new Set<string>();

    for (const c of cards) {
      const chunk = c.slice(0, 2600);
      const titleMatch = chunk.match(/<a[^>]*href="([^"]+)"[^>]*class="build-card-title"[^>]*>([^<]+)</i);
      const title = titleMatch ? decodeHtmlEntities(titleMatch[2]) : '';
      if (!title) continue;

      const guideUrl = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : null;
      const version = chunk.match(/build-card-tag--version[^>]*>([^<]+)</i)?.[1]?.trim() ?? null;
      const author = chunk.match(/build-card-tag--author[^>]*>([^<]+)</i)?.[1]?.trim() ?? null;
      const popularity = chunk.match(/build-card-tag--metric[^>]*>(?:<[^>]+>)*([^<]+)</i)?.[1]?.trim() ?? null;
      const pobbMatch = chunk.match(/https?:\/\/pobb\.in\/(?:u\/[^/"'\s]+\/)?[A-Za-z0-9_-]+/i);
      const pobbInUrl = pobbMatch ? pobbMatch[0] : null;
      const tags = [...chunk.matchAll(/<span class="build-card-tag">([^<]+)<\/span>/gi)].map((m) =>
        decodeHtmlEntities(m[1])
      );

      const dedupeKey = pobbInUrl || `${author ?? ''}:${title}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      guides.push({
        game: opts.game,
        ascendancy: opts.ascendancy ?? null,
        title,
        author: author ? decodeHtmlEntities(author) : null,
        version,
        popularity,
        popularityScore: parsePopularityScore(popularity),
        tags,
        pobbInUrl,
        guideUrl,
        source: 'poebuilds.cc'
      });
    }

    const ranked = filterAndRankDiscoveredGuides(guides, {
      skillQuery: opts.skillQuery,
      exclude: opts.exclude,
      preset: opts.preset,
      onlyWithPobbIn: opts.onlyWithPobbIn,
      limit: opts.limit
    });

    return {
      url: pageUrl,
      fromCache,
      fetchedAt,
      fallbackUsed: ranked.fallbackUsed,
      appliedExclude: ranked.appliedExclude,
      appliedPreset: ranked.appliedPreset,
      guides: ranked.guides
    };
  }

  private async fetchBuildIndexState(game: GameId, cacheKey: string): Promise<{ data: RawBuildIndexState; fetchedAt: string }> {
    const url = `https://poe.ninja/${game}/api/data/build-index-state`;
    try {
      const res = await this.http.getText(url, 'application/json');
      if (res.status !== 200) {
        throw new Error(`poe.ninja build-index-state returned HTTP ${res.status}`);
      }
      const parsed = JSON.parse(res.text) as RawBuildIndexState;
      const entry = this.cache.set(cacheKey, parsed, INDEX_TTL_MS);
      return { data: parsed, fetchedAt: entry.fetchedAt };
    } catch (err) {
      const stale = this.cache.get<RawBuildIndexState>(cacheKey, true);
      if (stale.hit && stale.entry) {
        return { data: stale.entry.data, fetchedAt: stale.entry.fetchedAt };
      }
      throw err;
    }
  }

  private normalizeLeagues(
    list?: Array<{ name?: string; url?: string; displayName?: string; hardcore?: boolean; isPrivate?: boolean }>
  ): NinjaLeagueInfo[] {
    return (list ?? [])
      .filter((l) => !l.isPrivate)
      .slice(0, 12)
      .map((l) => ({
        name: String(l.name ?? ''),
        url: String(l.url ?? ''),
        displayName: String(l.displayName ?? l.name ?? ''),
        hardcore: Boolean(l.hardcore),
        isPrivate: Boolean(l.isPrivate)
      }));
  }
}
