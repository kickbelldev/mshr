// 생성 파일: scripts/bundle.mjs가 packages/core/src/latest.ts를 복사한다. 고치지 말 것.
/**
 * "마지막 조회만 화면을 바꾼다"는 규칙. 지도 화면(packages/cli/ui/bridge.ts)과 Claude 패널(plugin/hooks)이 같이 쓴다.
 * 패널 쪽 plugin/hooks/latest.ts는 scripts/bundle.mjs가 이 파일을 그대로 복사한 것이다 (고치려면 이 파일을).
 *
 * 조회를 보낼 때 번호를 받고(ask), 응답이 오면 그 번호가 아직 마지막인지(current) 본다.
 * 조회 없이 보는 것이 바뀌면(대상 변경, 호스트가 결과를 직접 보냄) supersede로 그 전 조회를 모두 낡게 한다.
 * 같은 대상을 다시 읽어도 먼저 보낸 조회의 늦은 응답(지난 실행의 succeeded)이 새 응답(running)을 덮지 못한다.
 */
export class Latest {
  private n = 0;

  /** 새 조회의 번호. 그 전에 보낸 조회는 모두 낡는다. */
  ask(): number {
    return ++this.n;
  }

  /** 조회 없이 보는 것이 바뀌었다: 보낸 조회는 모두 낡는다. */
  supersede(): void {
    this.n++;
  }

  /** 이 번호의 응답이 화면과 타이머를 바꿔도 되나. */
  current(ticket: number): boolean {
    return ticket === this.n;
  }
}
