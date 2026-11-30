// UT Austin majors for the major search fields, split by level (LOOP-299).
//
// Shared by onboarding (CreateAccount) and Edit Profile, so a major that
// exists in one place exists in the other -- otherwise a user can't re-select
// what they originally picked.
//
// WHY TWO LISTS. The old single list was undergraduate-only in practice: no
// MBA, no MSBTAI, no PhD programs, so a grad student picked something vaguely
// related or nothing. Year is now asked first and decides which list is shown:
// "Graduate" gets GRADUATE_MAJORS, every other year gets UNDERGRADUATE_MAJORS.
//
// WHERE THEY CAME FROM. The registrar's catalog, pulled 2026-10-15
// (catalog.utexas.edu/undergraduate/programs and /graduate/programs),
// collapsed from concentrations ("Biology, Marine Science") to the major a
// student would name. Certificates and dual-degree combinations are left out;
// the field is already multi-select.
//
// THE CATALOG LAGS ON RENAMES. It still lists "Information Technology and
// Management (MSITM)"; McCombs renamed it the MS in Business Technology and AI.
// These lists follow the program, because a student searches for what is on
// their own degree plan. When refreshing from the catalog, diff against these
// lists and add a LEGACY_MAJORS entry for anything that disappears, rather than
// orphaning the users who picked it. user_majors is free TEXT with no
// server-side check, so the client is the only guard.

export const UNDERGRADUATE_MAJORS: readonly string[] = [
  'Accounting',
  'Acting',
  'Advertising',
  'Aerospace Engineering',
  'African and African Diaspora Studies',
  'American Studies',
  'Anthropology',
  'Applied Movement Science',
  'Architectural Engineering',
  'Architectural Studies',
  'Architecture',
  'Art Education',
  'Art History',
  'Arts and Entertainment Technologies',
  'Asian Cultures and Languages',
  'Asian Studies',
  'Astronomy',
  'Athletic Training',
  'Behavioral and Social Data Science',
  'Biochemistry',
  'Biological Sciences',
  'Biology',
  'Biomedical Engineering',
  'Business Administration',
  'Business Analytics',
  'Chemical Engineering',
  'Chemistry',
  'Civics Honors',
  'Civil Engineering',
  'Classical Languages',
  'Classical Studies',
  'Climate System Science',
  'Communication and Leadership',
  'Communication Studies',
  'Composition',
  'Computational Engineering',
  'Computer Science',
  'Dance',
  'Design',
  'Economics',
  'Education',
  'Electrical and Computer Engineering',
  'English',
  'Environmental Engineering',
  // Not in the catalog's collapsed list, but a real UT degree (B.S.
  // Environmental Science), and a current user's stored major.
  'Environmental Science',
  'Ethnic Studies',
  'European Studies',
  'Exercise Science',
  'Finance',
  'French Studies',
  'General Geology',
  'Geographical Sciences',
  'Geography',
  'Geophysics',
  'Geosciences',
  'Geosystems Engineering',
  'German',
  'Government',
  'Great Books',
  'Health and Society',
  'Health Promotion and Behavioral Science',
  'History',
  'History and Computer Science',
  'Human Development and Family Sciences',
  'Human Dimensions of Organizations',
  'Human Ecology',
  'Humanities',
  'Hydrology and Water Resources',
  'Informatics',
  'Interior Design',
  'International Business',
  'International Relations and Global Studies',
  'Italian Studies',
  'Jazz',
  'Jewish Studies',
  'Journalism',
  'Latin American Studies',
  'Linguistics',
  'Linguistics and Computer Science',
  'Management',
  'Management Information Systems',
  'Marketing',
  'Mathematics',
  'Mechanical Engineering',
  'Medical Laboratory Science',
  'Mexican American and Latina/o Studies',
  'Middle Eastern Studies',
  'Music',
  'Music Education',
  'Music Performance',
  'Music Studies',
  'Neuroscience',
  'Neuroscience and Computer Science',
  'Nursing',
  'Nutrition',
  'Petroleum Engineering',
  'Philosophy',
  'Physical Culture and Sports Studies',
  'Physics',
  'Plan II Honors',
  'Psychology',
  'Public Affairs',
  'Public Health',
  'Public Relations',
  'Race, Indigeneity, and Migration',
  'Radio-Television-Film',
  'Religious Studies',
  'Rhetoric and Writing',
  'Russian, East European, and Eurasian Studies',
  'Social Work',
  'Sociology',
  'Spanish',
  'Speech, Language, and Hearing Sciences',
  'Sport Management',
  'Statistics and Data Science',
  'Strategy and Statecraft',
  'Studio Art',
  'Supply Chain Management',
  'Sustainability Studies',
  'Textiles and Apparel',
  'Theatre and Dance',
  'Theatre Education',
  'Urban Studies',
  "Women's and Gender Studies",
  'Youth and Community Studies',
];

// Master's and doctoral programs.
export const GRADUATE_MAJORS: readonly string[] = [
  'Accounting',
  'Advertising',
  'Aerospace Engineering',
  'African and African Diaspora Studies',
  'American Studies',
  'Anthropology',
  'Architectural History',
  'Architecture',
  'Art Education',
  'Art History',
  'Artificial Intelligence',
  'Asian Cultures and Languages',
  'Asian Studies',
  'Astronomy',
  'Audiology',
  'Biochemistry',
  'Biomedical Engineering',
  'Business Administration',
  'Business Analytics',
  // McCombs' MSBTAI, formerly Information Technology and Management (MSITM).
  'Business Technology and AI',
  'Cell and Molecular Biology',
  'Chemical Engineering',
  'Chemistry',
  'Civil Engineering',
  'Classics',
  'Clinical Nurse Specialist',
  'Clinical Psychology',
  'Communication Studies',
  'Community and Regional Planning',
  'Comparative Literature',
  'Computational Science, Engineering, and Mathematics',
  'Computer Science',
  'Conducting',
  'Creative Writing',
  'Curriculum and Instruction',
  'Dance',
  'Data Science',
  'Design',
  'Ecology, Evolution, and Behavior',
  'Economics',
  'Educational Leadership and Policy',
  'Educational Psychology',
  'Electrical and Computer Engineering',
  'Energy and Earth Resources',
  'Energy Management',
  'Engineering Management',
  'Engineering Mechanics',
  'English',
  'Environmental and Water Resources Engineering',
  'Finance',
  'French',
  'Geography',
  'Geological Sciences',
  'Germanic Studies',
  'Global Policy Studies',
  'Government',
  'Historic Preservation',
  'History',
  'Human Development and Family Sciences',
  'Human Dimensions of Organizations',
  'Humanities, Health, and Medicine',
  'Iberian and Latin American Languages and Cultures',
  'Information Security and Privacy',
  'Information Studies',
  'Information, Risk, and Operations Management',
  'Interior Design',
  'Italian Studies',
  'Journalism and Media',
  'Kinesiology',
  'Landscape Architecture',
  'Latin American Studies',
  'Linguistics',
  'Management',
  'Marine Science',
  'Marketing',
  'Materials Science and Engineering',
  'Mathematics',
  'Mechanical Engineering',
  'Mexican American and Latina/o Studies',
  'Microbiology',
  'Middle Eastern Languages and Cultures',
  'Middle Eastern Studies',
  'Music',
  'Music and Human Learning',
  'National Security',
  'Neuroscience',
  'Nurse Practitioner',
  'Nursing Practice',
  'Nursing Science',
  'Nutritional Sciences',
  'Operations Research and Industrial Engineering',
  'Petroleum Engineering',
  'Pharmaceutical Sciences',
  'Philosophy',
  'Physics',
  'Plant Biology',
  'Prevention Science',
  'Psychology',
  'Public Affairs',
  'Public Leadership',
  'Public Policy',
  'Radio-Television-Film',
  'Religious Studies',
  'Rhetoric and Writing Studies',
  'Russian, East European, and Eurasian Studies',
  'Science, Technology, Engineering, and Mathematics Education',
  'Semiconductor Science and Engineering',
  'Social Work',
  'Sociology',
  'Special Education',
  'Speech, Language, and Hearing Sciences',
  'Statistics',
  'Studio Art',
  'Subsurface Energy Engineering',
  'Sustainable Design',
  'Technology Commercialization',
  'Theatre',
  'Translational Science',
  'Urban Design',
  "Women's and Gender Studies",
  'Writing',
];

/** Both levels, deduplicated and sorted. For a user with no year yet. */
export const MAJORS: readonly string[] = [
  ...new Set([...UNDERGRADUATE_MAJORS, ...GRADUATE_MAJORS]),
].sort((a, b) => a.localeCompare(b));

/** The list to offer for a year classification (see app/lib/yearOptions.ts). */
export function majorsForYear(year: string | null | undefined): readonly string[] {
  if (!year) return MAJORS;
  return year === 'Graduate' ? GRADUATE_MAJORS : UNDERGRADUATE_MAJORS;
}

/**
 * Stored names from earlier lists, mapped to their current label. Every entry
 * of the pre-LOOP-299 list that the catalog refresh renamed or folded in, plus
 * the MSITM rename. A stored name with no entry here and no place in either
 * list passes through untouched (see normalizeMajor).
 */
const LEGACY_MAJORS: Record<string, string> = {
  'Information Technology and Management': 'Business Technology and AI',
  'Actuarial Science': 'Mathematics',
  'All-Level Special Education': 'Education',
  'Architecture / Architectural Engineering Dual Degree Program': 'Architecture',
  'Art Education (UTeach Art)': 'Art Education',
  'Behavioral and Social Data Sciences': 'Behavioral and Social Data Science',
  'Early Childhood to 6th Grade Bilingual Generalist Certification': 'Education',
  'Early Childhood to 6th Grade ESL Generalist Certification': 'Education',
  French: 'French Studies',
  'Health & Society': 'Health and Society',
  Italian: 'Italian Studies',
  'Mexican American & Latina/o Studies': 'Mexican American and Latina/o Studies',
  'Physical Culture and Sports': 'Physical Culture and Sports Studies',
  'Russian, East European and Eurasian Studies': 'Russian, East European, and Eurasian Studies',
  'UTeach Dance (Dance Education)': 'Dance',
  'UTeach Music (Music Studies)': 'Music Studies',
  'UTeach Theatre (Theatre Studies)': 'Theatre Education',
};

/**
 * A stored major as this build labels it. Mirrors normalizeYear: unknown
 * values pass through rather than being dropped, so a user never silently
 * loses a pick on load.
 */
export function normalizeMajor(stored: string): string {
  return LEGACY_MAJORS[stored] ?? stored;
}

/** normalizeMajor over a stored list, without creating duplicates. */
export function normalizeMajors(stored: readonly string[] | null | undefined): string[] {
  return [...new Set((stored ?? []).map(normalizeMajor))];
}

/**
 * After the year changes: the picks the new list still offers, and the ones it
 * doesn't. Callers drop `removed` and tell the user, rather than keeping a
 * value the dropdown can no longer offer (the LOOP-267 class of bug).
 */
export function partitionMajorsForYear(
  selected: readonly string[],
  year: string | null | undefined,
): { kept: string[]; removed: string[] } {
  const offered = new Set(majorsForYear(year));
  const kept: string[] = [];
  const removed: string[] = [];
  for (const major of selected) (offered.has(major) ? kept : removed).push(major);
  return { kept, removed };
}
