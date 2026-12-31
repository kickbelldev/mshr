/** 리드가 차례를 끝낸 뒤 그래프에 아직 듣지 못한 일이 있는가. 사용자가 리드 모르게 태스크를 다시 돌렸을 수 있다. */
import { deriveState, readCursor, runOutcome, type Store } from "@mshr/core";

/** 리드는 msh wait로 듣는다. 그 뒤에 끝난 것이 있거나 할 일이 남았으면 아직 모른다. */
export function isUnheard(store: Store): boolean {
  const events = store.events();
  return runOutcome(deriveState(events)) === "incomplete" || events.slice(readCursor(store)).some((event) => event.type === "finish");
}
