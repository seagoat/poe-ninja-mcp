import assert from 'node:assert/strict';
import test from 'node:test';
import { filterAndRankDiscoveredGuides, parseDiscoverQuery } from '../ninja-client.js';
import type { DiscoveredBuildGuide } from '../types.js';

function makeGuide(overrides: Partial<DiscoveredBuildGuide>): DiscoveredBuildGuide {
  return {
    game: 'poe2',
    ascendancy: 'Gemling Legionnaire',
    title: 'Sample Build',
    author: 'Creator',
    version: '1.0',
    popularity: '10k',
    popularityScore: 10000,
    tags: [],
    pobbInUrl: 'https://pobb.in/abc123',
    guideUrl: 'https://poebuilds.cc/sample',
    source: 'poebuilds.cc',
    ...overrides
  };
}

test('parseDiscoverQuery splits positive keywords and inline !negations', () => {
  const res = parseDiscoverQuery('Oil Grenade !Mageblood !Headhunter', ['Mirror', '!Astramentis']);
  assert.deepEqual(res.includeTokens, ['oil', 'grenade']);
  assert.deepEqual(res.excludeTerms, ['mageblood', 'headhunter', 'mirror', 'astramentis']);
});

test('filterAndRankDiscoveredGuides respects !negations and league_start/boss_killer/hc_tank/sleeper presets', () => {
  const guides: DiscoveredBuildGuide[] = [
    makeGuide({
      title: 'Spark Mageblood Mirror Tier Endgame',
      popularityScore: 95000,
      tags: ['Endgame', 'Mageblood']
    }),
    makeGuide({
      title: 'Spark League Start Budget SSF Friendly',
      popularityScore: 18000,
      tags: ['League Start', 'Budget', 'SSF']
    }),
    makeGuide({
      title: 'Spark Uber Boss Killer Arbiter Destroyer',
      popularityScore: 22000,
      tags: ['Uber Boss', 'Single Target']
    }),
    makeGuide({
      title: 'Spark Hardcore Tank Max Block Immortal',
      popularityScore: 12000,
      tags: ['HC', 'Tank', 'Block']
    })
  ];

  // Inline negation removes Mageblood guide
  const noMb = filterAndRankDiscoveredGuides(guides, { skillQuery: 'Spark !Mageblood' });
  assert.equal(noMb.guides.length, 3);
  assert.ok(noMb.guides.every((g) => !g.title.toLowerCase().includes('mageblood')));

  // league_start auto-excludes Mageblood and ranks League Start #1
  const starter = filterAndRankDiscoveredGuides(guides, { preset: 'league_start' });
  assert.equal(starter.guides[0].title, 'Spark League Start Budget SSF Friendly');
  assert.ok(starter.guides.every((g) => !g.title.toLowerCase().includes('mageblood')));

  // boss_killer ranks Boss Killer #1
  const bosser = filterAndRankDiscoveredGuides(guides, { preset: 'boss_killer' });
  assert.equal(bosser.guides[0].title, 'Spark Uber Boss Killer Arbiter Destroyer');

  // hc_tank ranks HC Tank #1
  const tank = filterAndRankDiscoveredGuides(guides, { preset: 'hc_tank' });
  assert.equal(tank.guides[0].title, 'Spark Hardcore Tank Max Block Immortal');

  // sleeper excludes Mageblood and surfaces off-meta budget/mid-pop guides first
  const sleeper = filterAndRankDiscoveredGuides(guides, { preset: 'sleeper' });
  assert.ok(sleeper.guides.every((g) => !g.title.toLowerCase().includes('mageblood')));
  assert.equal(sleeper.guides[0].title, 'Spark League Start Budget SSF Friendly');
});
