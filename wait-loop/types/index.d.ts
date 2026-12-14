/**
 * wait-loop's state contract.
 *
 * There is no $.state key. One turn's failure count lives in the hooks
 * module's memory and goes at the next main-loop turn: no history is kept.
 * The only stored value is `disabled` in $.store, set by `/wait-loop off`.
 */

/** How a Bash command exited, as bet-on-your-agent's `/call` names it: `green` for exit 0, `red` for anything else. */
export type ExitColor = 'green' | 'red'

declare module 'claude-code' {
  interface PluginState {
    'wait-loop': Record<string, never>
  }
}
