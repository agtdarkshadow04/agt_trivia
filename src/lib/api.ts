import type { CorrectAnswer, MatchingPair, NumericAnswer, QuestionType } from './questionTypes.js';
import type { ReportReason, ReportStatus } from './validation.js';

/**
 * API types and helpers shared by the server and the browser (REPO-3, FE-2).
 */

/** A lowercase or uppercase RFC 9562 UUIDv4 (DATA-6); IDs are stored lowercase. */
export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** `GET /api/health` (SRV-11). */
export interface Health {
  status: 'ok' | 'maintenance';
}

/** The member roles (#17), each with every power of the ones before it. */
export const memberRoles = ['Player', 'Editor', 'Moderator'] as const;
export type MemberRole = typeof memberRoles[number];

/**
 * Whether `role` has at least the powers of `minimum` (#17): Players play and
 * keep a score history, Editors also write questions, Moderators also review
 * them and manage categories. The server authorizes with this, never the UI.
 */
export function roleAtLeast(role: MemberRole, minimum: MemberRole) {
  return memberRoles.indexOf(role) >= memberRoles.indexOf(minimum);
}

export type AuthSource = 'local' | 'agt_iam';

/** `GET /api/member/session` (#17): the signed-in member. */
export interface MemberSession {
  id: string;
  username: string | null;
  displayName: string;
  role: MemberRole;
  authSource: AuthSource;
}

/** A member account as the Admin sees it (#17). */
export interface AdminMember extends MemberSession {
  isActive: boolean;
  /** An AGT member's traveller ID and AGT IAM tier (#18); null for a local member. */
  travellerId: string | null;
  iamPermission: string | null;
  createdAt: string;
  updatedAt: string;
  /** The member's last successful sign-in (#48), or null when they never signed in. */
  lastSignInAt: string | null;
}

/** `GET /api/categories` (#15): a category as visitors see it. */
export interface PublicCategory {
  id: string;
  shortName: string;
  name: string;
  description: string;
  priority: number;
  /** Approved questions. */
  questionCount: number;
  /** The cover image (#107): served at `imageUrl(cover.imageId)`, with its alt text. */
  cover: CategoryCover | null;
}

/** A category's cover image (#107), or a question's image (#108): the image's ID and its alt text. */
export interface CategoryCover {
  imageId: string;
  alt: string;
}

export type QuestionImage = CategoryCover;

/** Where the server serves an uploaded image anyone may see (#107): a cover, or an approved question's image. */
export function imageUrl(imageId: string) {
  return `/api/images/${encodeURIComponent(imageId)}`;
}

/** Where the server serves an image to a member who may read its question, approved or not (#108, SEC-9). */
export function memberImageUrl(imageId: string) {
  return `/api/member/images/${encodeURIComponent(imageId)}`;
}

export type QuizLength = 'short' | 'long' | 'all';

/** An approved question as visitors see it (#15). */
export interface PublicQuestion {
  id: string;
  /** #100: only types members may write appear (`AVAILABLE_QUESTION_TYPES`). */
  type: QuestionType;
  prompt: string;
  /** Answer choices shuffled anew for every quiz (#41), True and False in that order, items to order, or the left-hand items to match; empty for typed answers. */
  choices: { id: string; text: string }[];
  /** A Matching question's right-hand items, shuffled; empty otherwise. */
  matches: { id: string; text: string }[];
  /** A Numeric question's unit; empty otherwise. */
  unit: string;
  /** More than one answer is correct; which ones only the check says (#98). */
  multiAnswer: boolean;
  /** #108: the question's image, or null. */
  image: QuestionImage | null;
  authorCredit: string | null;
}

/** `POST /api/quiz/check` (#98): one answer checked on the server. */
/** #110: one of the day's questions, with its place and category. */
export interface DailyQuestion extends PublicQuestion {
  position: number;
  category: { shortName: string; name: string };
}

/** #110: how each question of a member's attempt turned out; never the answer given. */
export interface DailyAttempt {
  questionCount: number;
  correctCount: number;
  countedCount: number;
  finished: boolean;
  answers: { position: number; status: 'pending' | 'answered' | 'left_out'; correct: boolean }[];
}

/** #110: days in a row the member finished the Daily Challenge, and the longest such run. */
export interface DailyStreak {
  current: number;
  best: number;
}

/** #110: today's Daily Challenge. */
export interface PublicDaily {
  day: string;
  nextDayAt: string;
  questions: DailyQuestion[];
}

/** #110: today's Daily Challenge for a member, with their attempt and streak. */
export interface MemberDaily extends PublicDaily {
  attempt: DailyAttempt | null;
  streak: DailyStreak;
}

export interface AnswerCheck extends CorrectAnswer {
  questionId: string;
  correct: boolean;
  /** #106: the "Did you know?" Markdown, empty for none; only ever sent with the check. */
  explanation: string;
  /** #106: an `http:` or `https:` link, empty for none. */
  sourceUrl: string;
}

/** `GET /api/categories/{id}/quiz?length=` (#15). */
/**
 * A drawn quiz's signed attempt (#45): a member's result sends `token` back,
 * so the server saves only answers to exactly the questions drawn, once.
 */
export interface QuizAttempt {
  id: string;
  token: string;
  /** After this the result can no longer be saved. */
  expiresAt: string;
}

export interface PublicQuiz {
  category: PublicCategory;
  length: QuizLength;
  questions: PublicQuestion[];
  attempt: QuizAttempt;
}

/** `GET /api/settings/public` (CFG-10): what the player UI needs, nothing sensitive. */
export interface PublicSettings {
  siteTitle: string;
  supportUrl: string;
  quizShortLength: number;
  quizLongLength: number;
  /** AGT sign-in (spec IAM-1): `signIn` is true while members can sign in with their AGT account. */
  iam: { signIn: boolean };
  /** Deprecated since 3.0.0: the same as `iam.signIn`; removed in 4.0.0 (VER-10). */
  agtSignIn: boolean;
  /** `ranked.enabled` (#66). */
  ranked: boolean;
  /** `daily.enabled` (#110). */
  daily: boolean;
  /** `uploads.maxImageBytes` (#107): the largest image a Moderator can upload. */
  maxImageBytes: number;
}

// --- Question authoring and review (#19) -----------------------------------------

export type MemberQuestionStatus = 'draft' | 'pending' | 'approved' | 'rejected';

/** A question as its author or a Moderator sees it (#19). */
export interface MemberQuestion {
  id: string;
  categoryId: string;
  prompt: string;
  status: MemberQuestionStatus;
  /** `choice` for every question before 3.0.0 (#100). */
  type: QuestionType;
  /** `choice`: 2 to 4 answers, in the author's order; more than one correct for a multi-answer question. Empty for other types. */
  choices: { id: string; text: string; isCorrect: boolean }[];
  /** `true_false`: whether the statement is true; null for other types. */
  isTrue: boolean | null;
  /** `numeric`: the answer, tolerance and unit; null for other types. */
  numeric: NumericAnswer | null;
  /** `short_answer` and `fill_blank`: the answers that count. */
  acceptedAnswers: string[];
  /** `ordering`: the items in the right order. */
  items: string[];
  /** `matching`: the pairs. */
  pairs: MatchingPair[];
  /** The "Submitted by" credit, or null. */
  authorCredit: string | null;
  /** A Moderator's reason for rejecting it; empty when there is none. */
  reviewNote: string;
  /** #106: Markdown as written; empty for none. */
  explanation: string;
  /** #106: an `http:` or `https:` link; empty for none. */
  sourceUrl: string;
  /** #108: the question's image, or null; set through its own route. */
  image: QuestionImage | null;
  createdBy: string | null;
  /** The author's display name, or null when they are gone or it was imported. */
  createdByName: string | null;
  approvedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionPage {
  items: MemberQuestion[];
  nextCursor: string | null;
}

/** `GET /api/member/question-counts`: the member's own questions by status, and for Moderators the review queue. */
export interface QuestionCounts {
  mine: Record<MemberQuestionStatus, number>;
  /** Every pending question, for Moderators; null for Editors. */
  reviewQueue: number | null;
  /** Every open question report, for Moderators; null for Editors (#46). */
  openReports: number | null;
}

/** A member's report of a problem with an approved question (#46), as Moderators see it. */
export interface QuestionReport {
  id: string;
  questionId: string;
  questionPrompt: string;
  questionStatus: MemberQuestionStatus;
  categoryId: string;
  categoryName: string;
  reason: ReportReason;
  note: string;
  /** With `answer_should_count` (#102): the answer the member typed; empty otherwise. */
  answer: string;
  status: ReportStatus;
  /** The reporting member, or null once deleted. */
  reportedBy: string | null;
  reportedByName: string | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolutionNote: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** The body of a new or changed question. */
export interface QuestionBody {
  categoryId: string;
  prompt: string;
  /** Left out, `choice` (#100); only the fields of the type are sent. */
  type?: QuestionType;
  choices?: { text: string; isCorrect: boolean }[];
  isTrue?: boolean;
  numeric?: NumericAnswer;
  acceptedAnswers?: string[];
  items?: string[];
  pairs?: MatchingPair[];
  /** #106: Markdown, stored as written; left out, none. */
  explanation?: string;
  /** #106: an `http:` or `https:` link; left out, none. */
  sourceUrl?: string;
  /** Moderators only; left out, it is the author's display name (new) or stays (changed). */
  authorCredit?: string | null;
}

// --- Category management (#20) ----------------------------------------------------

/** A category as Moderators manage it: its questions counted by status, and its version. */
export interface ManagedCategory {
  id: string;
  shortName: string;
  name: string;
  description: string;
  priority: number;
  questionCounts: Record<MemberQuestionStatus, number>;
  cover: CategoryCover | null;
  /** #109: featured on the home page. */
  featured: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** #109: what the home page shows (`GET /api/home`). */
export interface HomePage {
  /** The featured category: chosen by a Moderator, or the day's; null when nothing can be played. */
  featured: { category: PublicCategory; chosen: boolean } | null;
  community: { questionCount: number; categoryCount: number; writerCount: number };
  recentQuestions: { id: string; type: QuestionType; prompt: string; authorCredit: string | null; approvedAt: string; category: { shortName: string; name: string } }[];
  /** The top of the ranked board while Ranked mode is on, else null. */
  rankedBoard: RankedBoardEntry[] | null;
  /** #110: today's Daily Challenge while it is on, else null. */
  daily: { day: string; questionCount: number } | null;
}

export interface CategoryBody {
  shortName: string;
  name: string;
  description: string;
  priority: number;
}

// --- Member score history (#21) ---------------------------------------------------

export interface QuizResultRecord {
  id: string;
  /** Null once the category has been deleted. */
  categoryId: string | null;
  categoryName: string;
  length: QuizLength;
  score: number;
  total: number;
  percent: number;
  finishedAt: string;
}

export interface CategoryStats {
  categoryId: string;
  categoryName: string;
  plays: number;
  bestPercent: number;
  averagePercent: number;
  lastPlayedAt: string;
  /** The latest 10 results' percentages, oldest first (#72). */
  recentPercents: number[];
}

/** A ranked run (#66); `totals` only once it has ended, and never which answers were right. */
export interface RankedRun {
  id: string;
  status: 'active' | 'finished' | 'forfeited';
  questionCount: number;
  secondsPerQuestion: number;
  closedCount: number;
  startedAt: string;
  finishedAt: string | null;
  totals: {
    score: number;
    correctCount: number;
    countedCount: number;
    averageAnswerMs: number | null;
    rating: number;
    ratingChange: number | null;
  } | null;
}

/** The question a ranked run is showing (#66): never its correct answers. */
export interface RankedQuestion {
  position: number;
  /** #100: what the player sees depends on it (#101–#104). */
  type: QuestionType;
  prompt: string;
  choices: { id: string; text: string }[];
  /** A Matching question's right-hand items (#104); empty otherwise. */
  matches: { id: string; text: string }[];
  /** A Numeric question's unit (#101); empty otherwise. */
  unit: string;
  multi: boolean;
  servedAt: string;
  /** This question's time limit in milliseconds (#105): the run's base seconds times its type's factor. */
  limitMs: number;
  deadline: string;
  /** Milliseconds left when the server answered. */
  remainingMs: number;
}

/** A member's own ranked standing (#66). */
/** #111: a ranked season, the span [startsAt, endsAt). */
export interface RankedSeason {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
}

/** #111: a finished season's final top places; a member who no longer appears publicly leaves an empty place. */
export interface HallOfFameSeason extends RankedSeason {
  entries: { place: number; displayName: string; rating: number; runs: number; accuracy: number }[];
}

export interface MyRanked {
  enabled: boolean;
  /** #111: the season running now; null in the off-season. `rating`, `runs` and `rank` are this season's, or this off-season's. */
  season: RankedSeason | null;
  questionsPerRun: number;
  secondsPerQuestion: number;
  rating: number | null;
  runs: number;
  provisional: boolean;
  accuracy: number | null;
  rank: number | null;
  activeRunId: string | null;
  history: { id: string; status: 'finished' | 'forfeited'; score: number; correctCount: number; countedCount: number; finishedAt: string }[];
}

/** The public ranked board (#66): display names only. */
/** A ranked member on the board (#66): display names only. */
export interface RankedBoardEntry {
  rank: number;
  displayName: string;
  rating: number;
  runs: number;
  accuracy: number;
}

export interface RankedLeaderboard {
  /** #111: the season running now, or null in the off-season, whose board this is. */
  season: RankedSeason | null;
  /** When the board started (null before any season) and ends (null when no season is planned). */
  periodStartsAt: string | null;
  periodEndsAt: string | null;
  ratingRuns: number;
  provisionalRuns: number;
  entries: RankedBoardEntry[];
  provisional: { displayName: string; rating: number; runs: number; accuracy: number }[];
}
