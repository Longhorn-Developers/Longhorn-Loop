/**
 * Major lists split by level (LOOP-299, app/lib/majors.ts).
 *
 * Pins: no duplicates, Business Technology and AI is graduate-only, every
 * legacy name maps to something a list actually offers, and every major a real
 * user had stored when this was written still resolves to an offered option.
 * app/lib/majors.ts is dependency-free, so it runs here under the server's
 * vitest even though only the client uses it.
 */

import { describe, expect, it } from 'vitest';
import {
  GRADUATE_MAJORS,
  MAJORS,
  UNDERGRADUATE_MAJORS,
  majorsForYear,
  normalizeMajor,
  normalizeMajors,
  partitionMajorsForYear,
} from '../../app/lib/majors';

const dupes = (list: readonly string[]) => list.filter((m, i) => list.indexOf(m) !== i);

describe('major lists', () => {
  it('have no duplicates', () => {
    expect(dupes(UNDERGRADUATE_MAJORS)).toEqual([]);
    expect(dupes(GRADUATE_MAJORS)).toEqual([]);
    expect(dupes(MAJORS)).toEqual([]);
  });

  it('combine both levels, sorted', () => {
    expect(new Set(MAJORS)).toEqual(new Set([...UNDERGRADUATE_MAJORS, ...GRADUATE_MAJORS]));
    expect([...MAJORS]).toEqual([...MAJORS].sort((a, b) => a.localeCompare(b)));
  });

  it('offer Business Technology and AI to graduate students only', () => {
    expect(GRADUATE_MAJORS).toContain('Business Technology and AI');
    expect(UNDERGRADUATE_MAJORS).not.toContain('Business Technology and AI');
  });
});

describe('majorsForYear', () => {
  it('routes Graduate to the graduate list and every other year to undergraduate', () => {
    expect(majorsForYear('Graduate')).toBe(GRADUATE_MAJORS);
    for (const year of ['Freshman', 'Sophomore', 'Junior', 'Senior']) {
      expect(majorsForYear(year)).toBe(UNDERGRADUATE_MAJORS);
    }
  });

  it('offers both lists when there is no year yet', () => {
    expect(majorsForYear('')).toBe(MAJORS);
    expect(majorsForYear(null)).toBe(MAJORS);
  });
});

describe('normalizeMajor', () => {
  it('maps the MSITM rename forward', () => {
    expect(normalizeMajor('Information Technology and Management')).toBe(
      'Business Technology and AI',
    );
  });

  it('maps every pre-LOOP-299 name to an option a list offers', () => {
    const legacy = [
      'Actuarial Science',
      'All-Level Special Education',
      'Architecture / Architectural Engineering Dual Degree Program',
      'Art Education (UTeach Art)',
      'Behavioral and Social Data Sciences',
      'Early Childhood to 6th Grade Bilingual Generalist Certification',
      'Early Childhood to 6th Grade ESL Generalist Certification',
      'French',
      'Health & Society',
      'Italian',
      'Mexican American & Latina/o Studies',
      'Physical Culture and Sports',
      'Russian, East European and Eurasian Studies',
      'UTeach Dance (Dance Education)',
      'UTeach Music (Music Studies)',
      'UTeach Theatre (Theatre Studies)',
      'Information Technology and Management',
    ];
    for (const name of legacy) expect(MAJORS).toContain(normalizeMajor(name));
  });

  it('passes unknown values through instead of dropping them', () => {
    expect(normalizeMajor('Something New')).toBe('Something New');
  });

  it('dedupes when two stored names map to one label', () => {
    expect(normalizeMajors(['French', 'French Studies'])).toEqual(['French Studies']);
    expect(normalizeMajors(null)).toEqual([]);
  });

  // Every distinct user_majors value in prod on 2026-11-30.
  it('keeps every major real users have stored', () => {
    const stored = [
      'Computer Science',
      'Electrical and Computer Engineering',
      'Management Information Systems',
      'Statistics and Data Science',
      'Mathematics',
      'Neuroscience',
      'Informatics',
      'Government',
      'Civil Engineering',
      'Chemical Engineering',
      'Accounting',
      'Sociology',
      'Social Work',
      'Medical Laboratory Science',
      'Mechanical Engineering',
      'Management',
      'Linguistics',
      'Journalism',
      'International Business',
      'Finance',
      'Environmental Science',
      'English',
      'Chemistry',
      'Aerospace Engineering',
      'Advertising',
    ];
    for (const name of stored) expect(UNDERGRADUATE_MAJORS).toContain(normalizeMajor(name));
  });
});

describe('partitionMajorsForYear', () => {
  it('drops picks the new level does not offer', () => {
    expect(partitionMajorsForYear(['Computer Science', 'Plan II Honors'], 'Graduate')).toEqual({
      kept: ['Computer Science'],
      removed: ['Plan II Honors'],
    });
  });

  it('keeps everything when the year is cleared', () => {
    expect(partitionMajorsForYear(['Business Technology and AI'], '')).toEqual({
      kept: ['Business Technology and AI'],
      removed: [],
    });
  });
});
