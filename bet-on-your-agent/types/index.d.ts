/**
 * bet-on-your-agent's state contract.
 *
 * Self-contained by design: no import, no reference. The hooks module imports
 * these types from '../types', and `claude plugin validate` holds every
 * $.state key the module names to what is declared here.
 */

/** How many files a turn was forecast, or found, to touch. */
export type FileBucket = '0' | '1' | '2-3' | '4+'

/**
 * The rotating bonus question's own dimension: which thing besides land/fail
 * is being forecast this turn.
 */
export type BonusDim = 'duration' | 'files' | 'toolCalls'

/**
 * Every bucket label across every bonus dimension, in one type, so a
 * `TurnRecord`'s guess and its outcome share a type regardless of which
 * dimension was asked that turn.
 */
export type BonusBucket = '<30s' | '30-90s' | '>90s' | '1' | '2-3' | '4+' | '0-2' | '3-6' | '7+'

/**
 * A calibration rank, worst to best, from the rolling Brier score.
 *
 * `Unranked` is not the worst rank, it is no rank: too few scored turns for
 * the number to mean anything yet.
 */
export type Rank = 'Unranked' | 'Coin-Flipper' | 'Bronze' | 'Silver' | 'Gold' | 'Platinum' | 'Oracle'

/** A climb from one rank to a better one, worth a celebratory line once. */
export type RankChange = { from: Rank; to: Rank }

/**
 * One turn, as it was forecast and as it turned out.
 *
 * `saidConfidence` and `saidFiles` are absent on a turn nobody bet on, and
 * `landed` stays absent until the person gives their verdict, so a record can
 * hold facts without being scorable.
 */
export type TurnRecord = {
  turnId: string
  /** When the turn ended, epoch milliseconds. */
  at: number
  durationMs: number
  /**
   * Distinct files the turn wrote.
   *
   * Not a count when `filesUnknown` is set: the working tree was too large to
   * snapshot, and `files` / `filesBucket` are then only placeholders.
   */
  files: number
  filesBucket: FileBucket
  /**
   * Set when the working tree was too large to snapshot.
   *
   * The file question is kept on the record and left out of the score, rather
   * than graded against a count of zero.
   */
  filesUnknown?: true
  /** Tool calls the turn made, of any kind, counted whether denied or not. */
  toolCalls: number
  /**
   * The session that recorded this turn.
   *
   * `/bet-recap`'s "this session" keeps the records that carry the id of the
   * session asking. Absent on a turn recorded before sessions were stamped,
   * which then stays out of a session that has an id.
   */
  sessionId?: string
  /** An interrupted turn is recorded but never scored. */
  isAborted: boolean
  /**
   * The opening of the prompt that started the turn.
   *
   * What anchors a forecast to something: a score says you are overconfident,
   * this says overconfident about what.
   */
  ask?: string
  /** The forecast, 0 to 1; absent when no bet was placed. */
  saidConfidence?: number
  saidFiles?: FileBucket
  /** The person's verdict; absent until they give it. */
  landed?: boolean
  /**
   * Set when the person waved the verdict away.
   *
   * Kept rather than deleted so the turn still counts as recorded, but it owes
   * nothing and is never scored.
   */
  isVerdictSkipped?: true
  /** Which bonus question this turn's rotation landed on; absent on a turn before this feature shipped. */
  bonusDim?: BonusDim
  /** The person's guess at that dimension; absent when the bonus was skipped. */
  saidBonus?: BonusBucket
  /**
   * How that dimension actually turned out.
   *
   * Set whenever `bonusDim` is, except a files bonus whose count is unknown:
   * that one is left unscored.
   */
  bonusActual?: BonusBucket
  /** The turn's `/files` bet and its result; absent when there was none. */
  filesBet?: FilesBet
  /** The turn's `/clock` bet and its result; absent when there was none, and on an interrupted turn. */
  clockBet?: ClockBet
  /**
   * The turn's `/call` bet and its result.
   *
   * Absent when there was none, on a turn where Claude ran no Bash command
   * with a known exit, and on an interrupted turn.
   */
  greenBet?: GreenBet
  /**
   * The turn's `/ask` bet and its result.
   *
   * Absent when there was none, and on an interrupted turn. Not `ask`, which
   * is the opening of the prompt.
   */
  askBet?: AskBet
}

/**
 * A `/files` bet (bet-files) and how it came out, kept on the turn's record.
 *
 * `said` holds the repo paths bet on, in the order typed. `hit` holds those
 * Claude changed through Edit, Write or NotebookEdit.
 */
export type FilesBet = {
  said: string[]
  hit: string[]
  /** Set when Claude changed no files that turn: the bet is kept and not scored. */
  isUnscored?: true
}

/**
 * A `/clock` bet (bet-clock) and how it came out, kept on the turn's record.
 *
 * `saidMs` is the time bet on and `tookMs` the time the turn took, both in
 * milliseconds. `hit` is whether they were within a quarter of `tookMs` of
 * each other, or within 10s when that is wider.
 */
export type ClockBet = {
  saidMs: number
  tookMs: number
  hit: boolean
}

/** How a Bash command exited, as `/call` names it: `green` for exit 0, `red` for anything else. */
export type ExitColor = 'green' | 'red'

/**
 * A `/call` bet (bet-green) and how it came out, kept on the turn's record.
 *
 * `said` is the color bet on. `last` is how Claude's last Bash command of
 * the turn exited, of those that ran with a known exit. `hit` is whether
 * the two are the same.
 */
export type GreenBet = {
  said: ExitColor
  last: ExitColor
  hit: boolean
}

/** What `/ask` names: `need` for a turn where Claude stops to ask you something, `solo` for one where it doesn't. */
export type AskGuess = 'need' | 'solo'

/**
 * An `/ask` bet (bet-ask) and how it came out, kept on the turn's record.
 *
 * `said` is what was bet on. `asked` is how many dialogs waited on the
 * person during the turn: permission dialogs, a subagent's included,
 * questions, plans to approve and MCP forms, each counted once. `hit` is
 * whether `need` met at least one, or `solo` met none.
 */
export type AskBet = {
  said: AskGuess
  asked: number
  hit: boolean
}

/** A yes/no guess, and what actually happened — the daily challenge's own shape, simpler than the main bet's because the outcome is read off the turn's own stats rather than a human verdict. */
export type DailyGuess = 'yes' | 'no'

/**
 * One calendar day's daily challenge, answered or skipped alike — at most
 * one per day, so a day already handled is never offered again.
 */
export type DailyChallengeRecord = {
  date: string
  dim: BonusDim
  /** The person's guess; absent when skipped. */
  guess?: DailyGuess
  /** What actually happened; set together with `correct` once the turn it was asked about lands. */
  actual?: DailyGuess
  /** Whether the guess matched; absent when skipped. */
  correct?: boolean
  /** Set when the person waved the day's challenge away. */
  isSkipped?: true
  /**
   * Set when the challenge was offered but the turn ended before it was
   * answered or declined — not scored, and no fact about what actually
   * happened is kept, only that today is handled so it is not asked again.
   */
  isNotTaken?: true
  /**
   * Set when the question was answered but the count it asks about could not
   * be read. Not scored, and it does not break a streak. Today stays handled.
   */
  isUnmeasured?: true
}

/** The most recent verdict given, kept so one press can take it back. */
export type LastVerdict = {
  turnId: string
  result: 'landed' | 'fixed' | 'skipped'
  /** Set when this verdict's score pushed the rolling rank up a level. */
  rankUp?: RankChange
}

/** The bet on the turn now running. */
export type OpenBet = {
  turnId: string
  /** The opening of the prompt that started this turn. */
  ask: string
  /** Distinct paths written so far this turn. Not the turn's count when `filesUnknown` is set. */
  files: string[]
  /**
   * Set when a look at the working tree gave up.
   *
   * The paths in `files` are then not a count: the row says the count is
   * unknown, and the file question is not scored.
   */
  filesUnknown?: true
  /**
   * What git saw changed when the turn started: path to content hash.
   *
   * An agent writes through a shell as often as through Edit, and only git
   * sees both, so the turn's files include every one whose content moved from
   * this. Absent outside a repository, where the tool calls are all there is.
   */
  baseline?: Record<string, string>
  saidConfidence?: number
  saidFiles?: FileBucket
  /** Tool calls made so far this turn, of any kind. */
  toolCalls: number
  /** Which dimension this turn's rotation offers as the bonus question. */
  bonusDim?: BonusDim
  /** The person's guess at `bonusDim`; absent until they answer. */
  saidBonus?: BonusBucket
  /**
   * Set when the person waved the bonus question away.
   *
   * Its own skip, separate from `isDeclined`: passing on the bonus costs
   * nothing and says nothing about the main bet.
   */
  isBonusDeclined?: true
  /**
   * Set when the person waved this turn's bet away.
   *
   * A prompt you cannot dismiss is a nag, so the band gets out of the way for
   * the rest of the turn rather than holding its buttons up unanswered.
   */
  isDeclined?: true
  /** Today's daily-challenge dimension, if today has not already been handled; absent otherwise. */
  dailyChallengeDim?: BonusDim
  /** The person's guess at `dailyChallengeDim`; absent until they answer. */
  saidDailyChallenge?: DailyGuess
  /**
   * Set when the person waved today's challenge away.
   *
   * Its own skip, separate from `isDeclined`: passing on it costs nothing
   * and says nothing about the bets already placed this turn.
   */
  isDailyChallengeDeclined?: true
  /** The repo paths of this turn's `/files` bet; absent until one is placed. */
  filesBet?: string[]
  /** Paths the edit tools wrote this turn, as the tools gave them, for the `/files` reveal. */
  edited?: string[]
  /** Set at Claude's first edit of the turn: `/files` takes no bet after it. */
  isFilesClosed?: true
  /** When this turn started, by `$.clock.now()`: `/clock` takes bets for its first 20s. */
  startedAt?: number
  /** The time this turn's `/clock` bet names, in milliseconds; absent until one is placed. */
  clockSaidMs?: number
  /** The color this turn's `/call` bet names; absent until one is placed. */
  callSaid?: ExitColor
  /**
   * Claude's own Bash calls this turn that have started and were not refused.
   *
   * `/call` takes no bet while this is above 0. A call counts from its start,
   * so no bet goes in while a command runs. A call that turns out not to have
   * run (a hook denied it, the person said no, a deny rule matched) takes its
   * count back. A subagent's calls are not counted.
   */
  callBashStarted?: number
  /**
   * How the last of Claude's own Bash commands to finish this turn exited.
   *
   * Only a command that ran with a known exit sets it: not one that was
   * refused, one moved to the background, or a subagent's. Absent until one has.
   */
  callLast?: ExitColor
  /**
   * The turn `askSaid`, `askToolsStarted` and `askDialogs` are for, as `/ask`
   * names it. Absent when that is `turnId`.
   *
   * Claude doesn't wait for turn.start, so a turn can have its first tool
   * call or dialog before that hook has opened it here. Those three are then
   * the new turn's already, and everything else is still the turn before's.
   * It is the new turn's id, or a name made for it when the call came before
   * the hook did. That name stays once the turn is open.
   */
  askTurn?: string
  /** What this turn's `/ask` bet names; absent until one is placed. */
  askSaid?: AskGuess
  /**
   * Claude's own tool calls this turn, of any tool, that have started and
   * were not refused.
   *
   * `/ask` takes no bet while this is above 0. A call counts from its start,
   * so no bet goes in while it runs. A call that turns out not to have run
   * (a hook denied it, a deny rule or a settings hook refused it, the person
   * said no) takes its count back. A subagent's calls are not counted.
   */
  askToolsStarted?: number
  /**
   * Dialogs that have waited on the person this turn: permission dialogs,
   * a subagent's included, questions, plans to approve and MCP forms, each
   * once. One counts as it opens. One that a hook answered in the person's
   * place, so it never showed, takes its count back.
   *
   * `/ask` takes no bet once this is above 0, and the bet is scored on it.
   */
  askDialogs?: number
}

declare module 'claude-code' {
  interface PluginState {
    'bet-on-your-agent': {
      open: OpenBet
      busy: boolean
      lastVerdict: LastVerdict | null
      /**
       * The most recent "Badge earned" note, shown once beside the band's
       * own scoring output; null until one is earned.
       */
      badgeNote: string | null
      /**
       * Bumped whenever the store changes.
       *
       * A `$.store` read does not subscribe a drawing the way a `$.state` read
       * does, so the sites read this to be redrawn when a record lands.
       */
      revision: number
      /**
       * The last turn history a read or a write actually produced.
       *
       * A drawing whose read fails shows this instead of an empty record,
       * which would look like the rank and the score had been wiped. Null
       * until a read has succeeded.
       */
      lastGoodTurns: TurnRecord[] | null
      /**
       * How many turns have offered a bonus question, counted forever rather
       * than off the history array's own length: that array is capped at 500,
       * so past the cap its length stops growing and the rotation would stall
       * on whichever dimension the cap landed on.
       */
      bonusRotation: number
      /**
       * When this session began, epoch milliseconds; null until `session.start`
       * has set it once.
       *
       * The recap card's "this session" is the records stamped with the
       * current session id. This timestamp is the fallback when the host
       * gives no id: every record at or after it.
       */
      sessionStartedAt: number | null
      /** A `/files` bet placed between turns, taken up by the next main turn; null when none waits. */
      pendingFilesBet: string[] | null
      /** A `/clock` bet placed between turns, in milliseconds, taken up by the next main turn; null when none waits. */
      pendingClockBet: number | null
      /** A `/call` bet placed between turns, taken up by the next main turn; null when none waits. */
      pendingCallBet: ExitColor | null
      /** An `/ask` bet placed between turns, taken up by the next main turn; null when none waits. */
      pendingAskBet: AskGuess | null
    }
  }
}
