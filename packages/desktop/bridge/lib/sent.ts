/**
 * 앱에 보낸 것. 같은 것을 다시 보내지 않게, 종류마다 마지막으로 보낸 대로를 기억한다.
 * 한 줄은 { 종류: 내용 } 하나다.
 */
export class Sent<Output extends object> {
  private last = new Map<string, string>();
  constructor(private write: (output: Output) => void) {}

  /** 그대로 보낸다. */
  send = (output: Output): void => {
    this.keep(output);
    this.write(output);
  };

  /** 지난번과 다를 때만 보낸다. */
  sendNew = (output: Output): void => {
    if (this.keep(output)) this.write(output);
  };

  /** 앱이 처음부터 그렇게 알고 있는 것. */
  assume(output: Output): void {
    this.keep(output);
  }

  /** 다음에는 같은 것이라도 보낸다. */
  forget(...kinds: string[]): void {
    for (const kind of kinds) this.last.delete(kind);
  }

  private keep(output: Output): boolean {
    let isNew = false;
    for (const [kind, value] of Object.entries(output)) {
      const now = JSON.stringify(value);
      isNew ||= this.last.get(kind) !== now;
      this.last.set(kind, now);
    }
    return isNew;
  }
}
