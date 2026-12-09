/**
 * Major -> college, for the Insights tab's "Top colleges" (LOOP-370, frame
 * 10463:37176).
 *
 * The keys are the labels in app/lib/majors.ts (UNDERGRADUATE_MAJORS and
 * GRADUATE_MAJORS), which is what user_majors stores. user_majors is free
 * TEXT, so it may hold a name from an older list: those are keys here too
 * (the legacy block at the bottom), and anything still unknown lands in
 * 'other' rather than being dropped -- a college breakdown whose shares
 * silently don't add up is worse than an honest "Other". test_major_colleges.ts fails when a major is added to either list
 * without an entry here.
 *
 * COLLEGE IDS. Where shared/colleges.ts (Explore's College Lens) already names
 * a college, the id is the same, so a future "tap a college to filter" can go
 * straight from one to the other. The rest are new here because College Lens
 * only lists colleges that have a scraper, and students major in all sixteen.
 *
 * ONE COLLEGE PER MAJOR. Cross-listed degrees (Environmental Science is run by
 * three colleges, Computational Science by the Oden Institute) go to the
 * college a student would most likely say they are in. This is a dashboard
 * breakdown, not an advising record; close beats exhaustive.
 *
 * Dependency-free so both sides can import it.
 */

export interface MajorCollege {
  id: string;
  name: string;
  /** Short label for a chart row. */
  short: string;
}

export const OTHER_COLLEGE_ID = 'other';

export const MAJOR_COLLEGES: readonly MajorCollege[] = [
  { id: 'cse', name: 'Cockrell School of Engineering', short: 'Cockrell' },
  { id: 'msb', name: 'McCombs School of Business', short: 'McCombs' },
  { id: 'cns', name: 'College of Natural Sciences', short: 'Natural Sciences' },
  { id: 'cola', name: 'College of Liberal Arts', short: 'Liberal Arts' },
  { id: 'mcc', name: 'Moody College of Communication', short: 'Moody' },
  { id: 'cfa', name: 'College of Fine Arts', short: 'Fine Arts' },
  { id: 'law', name: 'School of Law', short: 'Law' },
  { id: 'cop', name: 'College of Pharmacy', short: 'Pharmacy' },
  { id: 'soa', name: 'School of Architecture', short: 'Architecture' },
  { id: 'coe', name: 'College of Education', short: 'Education' },
  { id: 'jsg', name: 'Jackson School of Geosciences', short: 'Geosciences' },
  { id: 'ischool', name: 'School of Information', short: 'iSchool' },
  { id: 'lbj', name: 'LBJ School of Public Affairs', short: 'LBJ' },
  { id: 'ssw', name: 'Steve Hicks School of Social Work', short: 'Social Work' },
  { id: 'son', name: 'School of Nursing', short: 'Nursing' },
  { id: 'dms', name: 'Dell Medical School', short: 'Dell Med' },
  { id: 'scl', name: 'School of Civic Leadership', short: 'Civic Leadership' },
  { id: OTHER_COLLEGE_ID, name: 'Other', short: 'Other' },
];

const C = (id: string, majors: string[]) => majors.map((m) => [m, id] as const);

const MAJOR_TO_COLLEGE: ReadonlyMap<string, string> = new Map([
  ...C('cse', [
    'Aerospace Engineering',
    'Architectural Engineering',
    'Biomedical Engineering',
    'Chemical Engineering',
    'Civil Engineering',
    'Computational Engineering',
    'Electrical and Computer Engineering',
    'Engineering Management',
    'Engineering Mechanics',
    'Environmental Engineering',
    'Environmental and Water Resources Engineering',
    'Materials Science and Engineering',
    'Mechanical Engineering',
    'Operations Research and Industrial Engineering',
    'Petroleum Engineering',
    'Semiconductor Science and Engineering',
    'Subsurface Energy Engineering',
  ]),
  ...C('msb', [
    'Accounting',
    'Business Administration',
    'Business Analytics',
    'Business Technology and AI',
    'Finance',
    'Information, Risk, and Operations Management',
    'International Business',
    'Management',
    'Management Information Systems',
    'Marketing',
    'Supply Chain Management',
    'Technology Commercialization',
  ]),
  ...C('cns', [
    'Artificial Intelligence',
    'Astronomy',
    'Biochemistry',
    'Biological Sciences',
    'Biology',
    'Cell and Molecular Biology',
    'Chemistry',
    'Computational Science, Engineering, and Mathematics',
    'Computer Science',
    'Data Science',
    'Ecology, Evolution, and Behavior',
    'Human Development and Family Sciences',
    'Human Ecology',
    'Marine Science',
    'Mathematics',
    'Medical Laboratory Science',
    'Microbiology',
    'Neuroscience',
    'Neuroscience and Computer Science',
    'Nutrition',
    'Nutritional Sciences',
    'Physics',
    'Plant Biology',
    'Public Health',
    'Statistics',
    'Statistics and Data Science',
    'Textiles and Apparel',
  ]),
  ...C('cola', [
    'African and African Diaspora Studies',
    'American Studies',
    'Anthropology',
    'Asian Cultures and Languages',
    'Asian Studies',
    'Behavioral and Social Data Science',
    'Classical Languages',
    'Classical Studies',
    'Classics',
    'Clinical Psychology',
    'Comparative Literature',
    'Creative Writing',
    'Economics',
    'English',
    'Ethnic Studies',
    'European Studies',
    'French',
    'French Studies',
    'Geographical Sciences',
    'Geography',
    'German',
    'Germanic Studies',
    'Government',
    'Health and Society',
    'History',
    'History and Computer Science',
    'Human Dimensions of Organizations',
    'Humanities',
    'Iberian and Latin American Languages and Cultures',
    'International Relations and Global Studies',
    'Italian Studies',
    'Jewish Studies',
    'Latin American Studies',
    'Linguistics',
    'Linguistics and Computer Science',
    'Mexican American and Latina/o Studies',
    'Middle Eastern Languages and Cultures',
    'Middle Eastern Studies',
    'Philosophy',
    'Plan II Honors',
    'Psychology',
    'Race, Indigeneity, and Migration',
    'Religious Studies',
    'Rhetoric and Writing',
    'Rhetoric and Writing Studies',
    'Russian, East European, and Eurasian Studies',
    'Sociology',
    'Spanish',
    'Sustainability Studies',
    'Urban Studies',
    "Women's and Gender Studies",
    'Writing',
  ]),
  ...C('mcc', [
    'Advertising',
    'Audiology',
    'Communication and Leadership',
    'Communication Studies',
    'Journalism',
    'Journalism and Media',
    'Public Relations',
    'Radio-Television-Film',
    'Speech, Language, and Hearing Sciences',
  ]),
  ...C('cfa', [
    'Acting',
    'Art Education',
    'Art History',
    'Arts and Entertainment Technologies',
    'Composition',
    'Conducting',
    'Dance',
    'Design',
    'Jazz',
    'Music',
    'Music and Human Learning',
    'Music Education',
    'Music Performance',
    'Music Studies',
    'Studio Art',
    'Theatre',
    'Theatre and Dance',
    'Theatre Education',
  ]),
  ...C('cop', ['Pharmaceutical Sciences']),
  ...C('soa', [
    'Architectural History',
    'Architectural Studies',
    'Architecture',
    'Community and Regional Planning',
    'Historic Preservation',
    'Interior Design',
    'Landscape Architecture',
    'Sustainable Design',
    'Urban Design',
  ]),
  ...C('coe', [
    'Applied Movement Science',
    'Athletic Training',
    'Curriculum and Instruction',
    'Education',
    'Educational Leadership and Policy',
    'Educational Psychology',
    'Exercise Science',
    'Health Promotion and Behavioral Science',
    'Kinesiology',
    'Physical Culture and Sports Studies',
    'Prevention Science',
    'Science, Technology, Engineering, and Mathematics Education',
    'Special Education',
    'Sport Management',
    'Youth and Community Studies',
  ]),
  ...C('jsg', [
    'Climate System Science',
    'Energy and Earth Resources',
    'Energy Management',
    'Environmental Science',
    'General Geology',
    'Geological Sciences',
    'Geophysics',
    'Geosciences',
    'Geosystems Engineering',
    'Hydrology and Water Resources',
  ]),
  ...C('ischool', ['Informatics', 'Information Security and Privacy', 'Information Studies']),
  ...C('lbj', [
    'Global Policy Studies',
    'National Security',
    'Public Affairs',
    'Public Leadership',
    'Public Policy',
  ]),
  ...C('ssw', ['Social Work']),
  ...C('son', [
    'Clinical Nurse Specialist',
    'Nurse Practitioner',
    'Nursing',
    'Nursing Practice',
    'Nursing Science',
  ]),
  ...C('dms', ['Humanities, Health, and Medicine', 'Translational Science']),
  ...C('scl', ['Civics Honors', 'Great Books', 'Strategy and Statecraft']),

  // Labels from earlier major lists that user_majors may still hold
  // (LEGACY_MAJORS in app/lib/majors.ts). Listed here rather than imported so
  // shared/ doesn't reach into app/; test_major_colleges.ts checks each one
  // lands in the same college as the label it was renamed to.
  ...C('msb', ['Information Technology and Management']),
  ...C('cns', ['Actuarial Science']),
  ...C('coe', [
    'All-Level Special Education',
    'Early Childhood to 6th Grade Bilingual Generalist Certification',
    'Early Childhood to 6th Grade ESL Generalist Certification',
    'Physical Culture and Sports',
  ]),
  ...C('soa', ['Architecture / Architectural Engineering Dual Degree Program']),
  ...C('cfa', [
    'Art Education (UTeach Art)',
    'UTeach Dance (Dance Education)',
    'UTeach Music (Music Studies)',
    'UTeach Theatre (Theatre Studies)',
  ]),
  ...C('cola', [
    'Behavioral and Social Data Sciences',
    'Health & Society',
    'Italian',
    'Mexican American & Latina/o Studies',
    'Russian, East European and Eurasian Studies',
  ]),
]);

/** The college id for a (normalized) major label; 'other' when unknown. */
export function collegeForMajor(major: string | null | undefined): string {
  if (!major) return OTHER_COLLEGE_ID;
  return MAJOR_TO_COLLEGE.get(major.trim()) ?? OTHER_COLLEGE_ID;
}

/** True when the label has an explicit entry (the coverage test uses this). */
export const hasCollegeForMajor = (major: string): boolean => MAJOR_TO_COLLEGE.has(major);

export function majorCollegeById(id: string): MajorCollege | undefined {
  return MAJOR_COLLEGES.find((c) => c.id === id);
}
