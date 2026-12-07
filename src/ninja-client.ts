import { DiskTtlCache, PoliteHttpClient } from './cache.js';
import type {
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
    hardcore?: boolean;
    statistics?: Array<{
      class?: string;
      skill?: string;
      percentage?: number;
      trend?: number;
    }>;
  }>;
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
      // Default: pick the primary challenge league (SC + HC + SSF variants)
      const primary = allLeagues.find(
        (l) => l.leagueUrl && !['standard', 'hardcore'].includes(l.leagueUrl.toLowerCase()) && !l.hardcore
      );
      if (primary?.leagueUrl) {
        const base = primary.leagueUrl.toLowerCase();
        matched = opts.includeHardcoreAndSsf !== false
          ? allLeagues.filter((l) => {
              const u = (l.leagueUrl ?? '').toLowerCase();
              return u === base || u === `${base}hc` || u === `${base}ssf` || u === `${base}hcssf`;
            })
          : [primary];
      } else {
        matched = allLeagues.slice(0, 4);
      }
    }

    const ascFilter = opts.ascendancy?.trim().toLowerCase();

    return matched.map((lb) => {
      const totalBuilds = Number(lb.total ?? 0);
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
        leagueName: String(lb.leagueName ?? lb.leagueUrl ?? 'Unknown'),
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
    onlyWithPobbIn?: boolean;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<{ url: string; fromCache: boolean; fetchedAt: string; guides: DiscoveredBuildGuide[] }> {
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

    const onlyPobb = opts.onlyWithPobbIn !== false;
    let filtered = onlyPobb ? guides.filter((g) => Boolean(g.pobbInUrl)) : guides;

    if (opts.skillQuery?.trim()) {
      const tokens = opts.skillQuery
        .toLowerCase()
        .split(/[\s,/|+-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
      const exactMatches = filtered.filter((g) => {
        const hay = `${g.title} ${g.tags.join(' ')} ${g.author ?? ''}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
      if (exactMatches.length > 0) {
        filtered = exactMatches;
      } else if (tokens.length > 1) {
        // Fallback: match any meaningful keyword (e.g. "Animate Weapon" or "PRAW" or "Poison")
        const partial = filtered.filter((g) => {
          const hay = `${g.title} ${g.tags.join(' ')}`.toLowerCase();
          return tokens.some((t) => hay.includes(t));
        });
        if (partial.length > 0) filtered = partial;
      }
    }

    // Sort: current-patch guides first, then by popularity descending
    filtered.sort((a, b) => b.popularityScore - a.popularityScore);

    return {
      url: pageUrl,
      fromCache,
      fetchedAt,
      guides: filtered.slice(0, Math.min(Math.max(opts.limit ?? 12, 1), 40))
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
