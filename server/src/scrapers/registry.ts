// Central list of every scraper. worker.ts iterates this list on the
// scrape cron; adding a new scraper is one line here plus a new file.
//
// Each entry is:
//   name:    short id used for logs, metrics, AND the manual trigger route slug
//   run:     the (env) => Promise<void> cron entrypoint
//   manual:  (optional) scrape function exposed via POST /events/scrape/:name
//            Accepts env + a freeform options bag from the request body.
// NOTE: Manual is used for testing and shold not be called in production

import type { Env } from '../worker';
import { run as runArchitecture, scrapeArchitecture } from './architecture';
import { run as runCivicLeadership, scrapeCivicLeadership } from './civicLeadership';
import { run as runCockrell, scrapeCockrell } from './cockrell';
import { run as runCs, scrapeCs } from './cs';
import { run as runEducation, scrapeEducation } from './education';
import { run as runFineArts, scrapeFineArts } from './finearts';
import { run as runGeosciences, scrapeGeosciences } from './geosciences';
// disabled to remove noisy events
// import { run as runHornsLink, scrapeHornsLink } from './hornslink';
// NOT the same thing as the line above: this one ingests ORGS only and never
// touches the events table. See scrapers/hornslinkOrgs.ts. It runs on its own
// daily cron, not the 6-hour event sweep, so it is absent from SCRAPERS.
import { run as runHornsLinkOrgs, manual as manualHornsLinkOrgs } from './hornslinkOrgs';
import { run as runIschool, scrapeIschool } from './ischool';
import { run as runLawSchool, scrapeLawSchool } from './lawSchool';
import { run as runLbj, scrapeLbj } from './lbj';
import { run as runLiberalArts, scrapeLiberalArts } from './liberalArts';
import { run as runMccombs, scrapeMccombs } from './mccombs';
import { run as runMoody, scrapeMoody } from './moody';
import { run as runNursing, scrapeNursing } from './nursing';
import { run as runSocialWork, scrapeSocialWork } from './socialWork';
import { run as runTexasAthletics, scrapeTexasAthletics } from './texasAthletics';
import { run as runTexasGlobal, scrapeTexasGlobal } from './texasGlobal';
import { run as runTexasToday } from './texasToday';

export interface ScraperEntry {
  name: string;
  run: (env: Env) => Promise<void>;
  /** If provided, the scraper is available via POST /events/scrape/:name */
  manual?: (env: Env, options: Record<string, unknown>) => Promise<unknown>;
}

export const SCRAPERS: ScraperEntry[] = [
  // Disabled to remove noisy events. THIS ALSO TURNS OFF ORG PAGES (LOOP-310):
  // hornslink is the only scraper that sets organization.sourceOrgId, so it is
  // the only source of events.host_organization_id. With it off, no scraped
  // event has a host org, and GET /orgs/:orgId/events, org profile events and
  // org avatars on event cards come up empty for every scraped org. Re-enabling
  // it, or resolving hosts some other way, is the open decision on LOOP-310.
  // { name: 'hornslink', run: runHornsLink, manual: scrapeHornsLink },
  { name: 'texasToday', run: runTexasToday },
  { name: 'mccombs', run: runMccombs, manual: scrapeMccombs },
  { name: 'moody', run: runMoody, manual: scrapeMoody },
  { name: 'texasGlobal', run: runTexasGlobal, manual: scrapeTexasGlobal },
  { name: 'lawSchool', run: runLawSchool, manual: scrapeLawSchool },
  { name: 'cola', run: runLiberalArts, manual: scrapeLiberalArts },
  { name: 'cockrell', run: runCockrell, manual: scrapeCockrell },
  { name: 'education', run: runEducation, manual: scrapeEducation },
  { name: 'cofa', run: runFineArts, manual: scrapeFineArts },
  { name: 'ischool', run: runIschool, manual: scrapeIschool },
  { name: 'nursing', run: runNursing, manual: scrapeNursing },
  { name: 'geosciences', run: runGeosciences, manual: scrapeGeosciences },
  { name: 'socialWork', run: runSocialWork, manual: scrapeSocialWork },
  { name: 'civicLeadership', run: runCivicLeadership, manual: scrapeCivicLeadership },
  { name: 'lbj', run: runLbj, manual: scrapeLbj },
  { name: 'soa', run: runArchitecture, manual: scrapeArchitecture },
  { name: 'cs', run: runCs, manual: scrapeCs },
  // Home games only (Austin venues), all sports. Source 'texas_athletics',
  // which the feed treats as campus-wide.
  { name: 'texasAthletics', run: runTexasAthletics, manual: scrapeTexasAthletics },
  // cns and pharmacy are retired from the cron (LOOP-309), not deleted. Both
  // read calendar.utexas.edu scoped by group_id, and both groups are EMPTY:
  // 0 events over a 365-day window, re-checked with the corrected page size.
  // The group_id filter itself works (Fine Arts' returns 270), so these
  // colleges simply don't publish there, and the two runs every six hours were
  // dead work. Anything they do post centrally still arrives through
  // texasToday, which reads the whole calendar. Re-add a line here if either
  // college starts publishing to its group, or point the scraper wherever it
  // does publish.
];

/**
 * The org directory scraper (LOOP-241).
 *
 * Kept OUT of SCRAPERS on purpose. Everything in that array runs on the
 * 6-hourly event cron and is expected to write events; this one writes only
 * `organizations` and runs daily, because org rosters barely move and the
 * detail-page pass is expensive. worker.ts dispatches it from its own cron.
 */
export const ORG_DIRECTORY_SCRAPER: ScraperEntry = {
  name: 'hornslinkOrgs',
  run: runHornsLinkOrgs,
  manual: manualHornsLinkOrgs,
};

/** Lookup a scraper by route slug. */
export function getManualScraper(slug: string): ScraperEntry['manual'] | undefined {
  if (slug === ORG_DIRECTORY_SCRAPER.name) return ORG_DIRECTORY_SCRAPER.manual;
  return SCRAPERS.find((s) => s.name === slug)?.manual;
}
