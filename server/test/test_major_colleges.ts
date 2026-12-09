/**
 * Major -> college coverage (LOOP-370, shared/majorColleges.ts).
 *
 * Pins: every major either list offers has an explicit college (adding a
 * major to app/lib/majors.ts without one fails here instead of quietly
 * landing in "Other" on every org's Insights tab), every legacy label lands
 * in the same college as the label it was renamed to, and unknown text is
 * 'other', never an exception.
 */

import { describe, expect, it } from 'vitest';
import { GRADUATE_MAJORS, normalizeMajor, UNDERGRADUATE_MAJORS } from '../../app/lib/majors';
import {
  collegeForMajor,
  hasCollegeForMajor,
  MAJOR_COLLEGES,
  OTHER_COLLEGE_ID,
} from '../../shared/majorColleges';

describe('major colleges', () => {
  it('maps every offered major to a real college', () => {
    const missing = [...UNDERGRADUATE_MAJORS, ...GRADUATE_MAJORS].filter(
      (m) => !hasCollegeForMajor(m),
    );
    expect(missing).toEqual([]);
    const ids = new Set(MAJOR_COLLEGES.map((c) => c.id));
    for (const m of [...UNDERGRADUATE_MAJORS, ...GRADUATE_MAJORS]) {
      expect(ids.has(collegeForMajor(m))).toBe(true);
      expect(collegeForMajor(m)).not.toBe(OTHER_COLLEGE_ID);
    }
  });

  it('puts legacy labels in the same college as their replacement', () => {
    for (const legacy of [
      'Information Technology and Management',
      'Actuarial Science',
      'All-Level Special Education',
      'Health & Society',
      'Italian',
      'UTeach Music (Music Studies)',
      'Physical Culture and Sports',
    ]) {
      expect(hasCollegeForMajor(legacy)).toBe(true);
      expect(collegeForMajor(legacy)).toBe(collegeForMajor(normalizeMajor(legacy)));
    }
  });

  it('spot-checks a few and falls back to other', () => {
    expect(collegeForMajor('Computer Science')).toBe('cns');
    expect(collegeForMajor('Mechanical Engineering')).toBe('cse');
    expect(collegeForMajor('Finance')).toBe('msb');
    expect(collegeForMajor('Underwater Basket Weaving')).toBe(OTHER_COLLEGE_ID);
    expect(collegeForMajor(null)).toBe(OTHER_COLLEGE_ID);
  });
});
