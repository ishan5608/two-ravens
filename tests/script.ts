import type { ScriptedTurn } from "@future-agi/omega-core/testing";

const sideEffects = ["one", "two", "three", "four", "five"];
export const plan: ScriptedTurn = { toolCalls: [{ id: "plan", name: "plan", arguments: { sideEffects, intended: [] } }] };

/**
 * Puts the plan first, and repeats a report: the first one without other faults is refused once while planned
 * behaviours are untested. `which` says if that is the first or the last report.
 */
export function planned(turns: ScriptedTurn[], which: "first" | "last" = "first"): ScriptedTurn[] {
  const at = turns[which === "first" ? "findIndex" : "findLastIndex"]((turn) => typeof turn === "object" && "toolCalls" in turn && turn.toolCalls?.some((call) => call.name === "report"));
  return [plan, ...(at < 0 ? turns : [...turns.slice(0, at), turns[at], ...turns.slice(at)])];
}
