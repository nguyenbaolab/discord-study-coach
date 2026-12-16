// Fixed daily tasks. Created once per local date; a later cron tick must not insert again.

/** First local date that includes public-school work. */
export const SCHOOL_START_DATE = "2027-01-06";

export interface StandingSpec {
  /** Stable id used in the job lock, not shown to her. */
  slug: string;
  title: string;
}

/** Case-insensitive, but diacritics stay. "vẽ" matches "Vẽ"; "Vé" does not. */
export function sameStandingTitle(title: string, specTitle: string): boolean {
  return title.normalize("NFC").toLowerCase() === specTitle.normalize("NFC").toLowerCase();
}

export const DAILY_STANDING: readonly StandingSpec[] = [
  { slug: "draw", title: "Vẽ" },
  { slug: "finnish", title: "Học tiếng Phần" },
];

export const SCHOOL_STANDING: StandingSpec = {
  slug: "school",
  title: "Bài trên trường công",
};

/** Standing tasks for a local date. School work starts on SCHOOL_START_DATE. */
export function standingTasksFor(localDate: string): readonly StandingSpec[] {
  if (localDate >= SCHOOL_START_DATE) return [...DAILY_STANDING, SCHOOL_STANDING];
  return DAILY_STANDING;
}
