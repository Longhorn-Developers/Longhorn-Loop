import { describe, expect, it } from 'vitest';
import { applyUTEmailDomain, suggestUTEmailDomains } from '../../shared/utEmail';

describe('suggestUTEmailDomains (LOOP-400 domain chips)', () => {
  it('shows nothing before anything is typed before the @', () => {
    expect(suggestUTEmailDomains('')).toEqual([]);
    expect(suggestUTEmailDomains('   ')).toEqual([]);
    expect(suggestUTEmailDomains('@ut')).toEqual([]);
  });

  it('shows all three while only the name is typed', () => {
    expect(suggestUTEmailDomains('todd.jenkins')).toEqual([
      'utexas.edu',
      'my.utexas.edu',
      'eid.utexas.edu',
    ]);
    expect(suggestUTEmailDomains('todd.jenkins@')).toHaveLength(3);
  });

  it('filters by what is typed after the @, case-insensitively', () => {
    expect(suggestUTEmailDomains('todd@m')).toEqual(['my.utexas.edu']);
    expect(suggestUTEmailDomains('todd@E')).toEqual(['eid.utexas.edu']);
    expect(suggestUTEmailDomains('todd@utexas')).toEqual(['utexas.edu']);
    expect(suggestUTEmailDomains('todd@gmail')).toEqual([]);
  });

  it('hides once a full UT domain is typed', () => {
    expect(suggestUTEmailDomains('todd@utexas.edu')).toEqual([]);
    expect(suggestUTEmailDomains('todd@my.utexas.edu')).toEqual([]);
  });
});

describe('applyUTEmailDomain', () => {
  it('appends the domain to a bare name', () => {
    expect(applyUTEmailDomain('todd.jenkins', 'utexas.edu')).toBe('todd.jenkins@utexas.edu');
  });

  it('replaces a partial or wrong domain', () => {
    expect(applyUTEmailDomain('todd@m', 'my.utexas.edu')).toBe('todd@my.utexas.edu');
    expect(applyUTEmailDomain(' todd@gmail.com ', 'eid.utexas.edu')).toBe('todd@eid.utexas.edu');
  });
});
