export type GameId = 'poe1' | 'poe2';

export type BenchmarkTier = 'leveling' | 'early' | 'mid' | 'late' | 'endgame' | 'ag' | 'other';

export interface NinjaLeagueInfo {
  name: string;
  url: string;
  displayName: string;
  hardcore?: boolean;
  isPrivate?: boolean;
}

export interface NinjaMetaStatEntry {
  ascendancy: string;
  skill: string | null;
  percentage: number;
  estimatedCount: number;
  trend: number;
}

export interface NinjaLeagueMetaOverview {
  game: GameId;
  leagueName: string;
  leagueUrl: string;
  hardcore: boolean;
  totalBuilds: number;
  fetchedAt: string;
  fromCache: boolean;
  statistics: NinjaMetaStatEntry[];
}

export interface ParsedPobItem {
  id: number;
  rarity: string;
  name: string;
  baseType: string;
  rawText: string;
  mods: string[];
  isUnique: boolean;
  isClusterJewel: boolean;
}

export interface ParsedItemSet {
  id: string;
  title: string;
  tier: BenchmarkTier;
  hasMageblood: boolean;
  hasHeadhunter: boolean;
  slots: Record<string, number>;
}

export interface ParsedGem {
  nameSpec: string;
  skillId: string | null;
  level: number;
  quality: number;
  enabled: boolean;
  isSupport: boolean;
  isAwakened: boolean;
}

export interface ParsedSkillGroup {
  slot: string | null;
  label: string | null;
  enabled: boolean;
  mainActiveSkill: number;
  gems: ParsedGem[];
}

export interface ParsedSkillSet {
  id: string;
  title: string;
  tier: BenchmarkTier;
  groups: ParsedSkillGroup[];
}

export interface ParsedTreeSpec {
  index: number;
  title: string;
  tier: BenchmarkTier;
  classId: number;
  ascendClassId: number;
  nodes: number[];
  masteryEffects: Array<{ nodeId: number; effectId: number }>;
  socketJewels: Record<number, number>;
}

export interface ParsedPobBuild {
  className: string;
  ascendancyName: string;
  level: number;
  mainSocketGroup: number;
  mainSkillName: string | null;
  pantheonMajor: string | null;
  pantheonMinor: string | null;
  bandit: string | null;
  spectres: string[];
  items: Record<number, ParsedPobItem>;
  itemSets: ParsedItemSet[];
  skillSets: ParsedSkillSet[];
  treeSpecs: ParsedTreeSpec[];
  activeItemSetId: string;
  activeSkillSetId: string;
  activeSpecIndex: number;
}

export interface DiscoveredBuildGuide {
  game: GameId;
  ascendancy: string | null;
  title: string;
  author: string | null;
  version: string | null;
  popularity: string | null;
  popularityScore: number;
  tags: string[];
  pobbInUrl: string | null;
  guideUrl: string | null;
  source: 'poebuilds.cc';
}

export interface BenchmarkRecord {
  id: string;
  game: GameId;
  title: string;
  sourceKind: 'xml_file' | 'pobb_in' | 'pob_code' | 'browser_import';
  sourceRef: string;
  tags: string[];
  notes?: string | null;
  importedAt: string;
  lastCheckedAt?: string;
  contentHash?: string;
  parsed: ParsedPobBuild;
  /** Optional saved XML path for direct pob-calc-mcp loading */
  xmlPath?: string | null;
}

export interface BenchmarkSummary {
  id: string;
  game: GameId;
  title: string;
  sourceKind: BenchmarkRecord['sourceKind'];
  sourceRef: string;
  className: string;
  ascendancyName: string;
  mainSkillName: string | null;
  level: number;
  tags: string[];
  importedAt: string;
  lastCheckedAt?: string;
  contentHash?: string;
  spectreCount: number;
  stages: Array<{
    itemSetId: string;
    title: string;
    tier: BenchmarkTier;
    hasMageblood: boolean;
    hasHeadhunter: boolean;
  }>;
  skillSetsCount: number;
  treeSpecsCount: number;
}

export interface GearSlotDiff {
  slot: string;
  slotCn: string;
  status: 'match' | 'missing_unique' | 'different_unique' | 'upgrade_rare' | 'player_extra' | 'both_empty';
  playerItem: { name: string; baseType: string; rarity: string; isUnique: boolean } | null;
  targetItem: { name: string; baseType: string; rarity: string; isUnique: boolean; keyMods: string[] } | null;
  note: string;
}

export interface SkillGroupDiff {
  mainSkillPlayer: string | null;
  mainSkillTarget: string | null;
  playerMainSupports: string[];
  targetMainSupports: string[];
  missingSupports: string[];
  extraPlayerSupports: string[];
  levelOrQualityGaps: Array<{
    gem: string;
    player: string;
    target: string;
  }>;
  missingUtilityGems: string[];
  extraPlayerUtilityGems: string[];
}

export interface PassiveTreeDiff {
  playerNodeCount: number;
  targetNodeCount: number;
  sharedNodeCount: number;
  overlapPct: number;
  missingInPlayer: Array<{ id: number; nameCn: string | null; nameEn: string | null }>;
  extraInPlayer: Array<{ id: number; nameCn: string | null; nameEn: string | null }>;
  playerMasteryCount: number;
  targetMasteryCount: number;
  missingMasteries: Array<{ nodeId: number; effectId: number; nodeNameCn: string | null }>;
}

export interface SpectreDiff {
  playerSpectres: string[];
  targetSpectres: string[];
  missingInPlayer: string[];
  extraInPlayer: string[];
}

export interface BenchmarkDiffReport {
  game: GameId;
  player: {
    xmlPath: string;
    className: string;
    ascendancyName: string;
    level: number;
    mainSkillName: string | null;
  };
  benchmark: {
    id: string;
    title: string;
    itemSetId: string;
    itemSetTitle: string;
    skillSetId: string;
    skillSetTitle: string;
    treeSpecIndex: number;
    treeSpecTitle: string;
    tier: BenchmarkTier;
    hasMageblood: boolean;
  };
  gearDiff: GearSlotDiff[];
  skillDiff: SkillGroupDiff;
  treeDiff: PassiveTreeDiff;
  spectreDiff: SpectreDiff;
  highlights: string[];
}

export interface ConsensusEntry {
  name: string;
  count: number;
  total: number;
  pct: number;
}

export interface CohortConsensusReport {
  game: GameId;
  cohortSize: number;
  filterSummary: string;
  includedBenchmarks: Array<{ id: string; title: string; stageTitle: string; tier: BenchmarkTier }>;
  gearBySlot: Record<string, ConsensusEntry[]>;
  mainSupports: ConsensusEntry[];
  utilityGems: ConsensusEntry[];
  spectres: ConsensusEntry[];
  topPassiveNodes: Array<ConsensusEntry & { nodeId: number; nameCn: string | null }>;
}

export type DiscoverBuildPreset = 'sleeper' | 'league_start' | 'boss_killer' | 'hc_tank';
