import type { AppContext } from './context.js';
import { leaderboardOptIn, setLeaderboardOptIn } from './repository/members.js';

/**
 * A member's own preferences (#49). For now, whether they appear on the
 * public ranked board (#66), by display name only; the per-category
 * leaderboards that came first were removed in 3.0.0 (#96).
 */

export function memberPreferences(context: AppContext, memberId: string) {
  return { leaderboardOptIn: leaderboardOptIn(context.db, memberId) };
}

export function updateMemberPreferences(context: AppContext, memberId: string, input: { leaderboardOptIn: boolean }) {
  setLeaderboardOptIn(context.db, memberId, input.leaderboardOptIn);
  return memberPreferences(context, memberId);
}
