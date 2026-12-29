import { setImmediate } from "node:timers/promises";
import { afterEach } from "vitest";

// msh를 동기로 띄우는(execFileSync) 테스트가 이어지면 Vitest는 테스트 사이를 마이크로태스크로만 넘어가 이벤트 루프가 돌지 않는다.
// 그러면 Vitest 본체가 보낸 응답을 읽지 못하고, 그런 구간이 60초를 넘으면 모두 통과하고도 `Timeout calling "onTaskUpdate"`로 실패한다.
// 테스트마다 한 번 쉬어 밀린 응답을 읽게 한다.
afterEach(() => setImmediate());
