import type { LoadedDecisions } from "../../src/application/decisions.ts";

/** The three Decisions families, all empty. */
export const noDecisions: LoadedDecisions = {
  decisions: [],
  openQuestions: [],
  toDos: [],
};
