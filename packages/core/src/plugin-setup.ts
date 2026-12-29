/**
 * mshr 플러그인을 앱에 설치하는 법 (msh setup). 앱마다 다른 것(명령 이름, 목록 모양, 설치 순서)은 커넥터가 PluginSetup으로 구현하고,
 * CLI의 setup.ts가 명령을 실제로 부르고 결과를 확인한다. 플러그인 파일을 앱 폴더에 직접 쓰지 않는다: 늘 그 앱의 명령을 거친다.
 */

/** 플러그인을 받는 곳. 저장소 루트의 마켓플레이스 파일 두 개가 이 이름들을 정한다. */
export const PLUGIN_REPO = "kickbelldev/mshr";
export const PLUGIN_NAME = "mshr";
export const MARKETPLACE_NAME = "mshr";
export const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`;

/** 앱의 명령을 부르는 손. 보기(read)와 바꾸기(run)를 나눠, --dry-run이 바꾸는 명령만 건너뛸 수 있게 한다. */
export interface AppCli {
  /** 상태를 JSON으로 읽는다. 명령이 실패하거나 JSON이 아니면 던진다. */
  read(args: readonly string[]): unknown;
  /** 앱을 바꾸는 명령. 실패하면 던진다. */
  run(args: readonly string[]): void;
}

export interface InstalledPlugin {
  version?: string;
  /** 사용자가 꺼 두었으면 false. msh setup은 꺼 둔 것을 다시 켜지 않는다. */
  enabled: boolean;
  /** GitHub 저장소가 아닌 곳에서 받은 경우 그 출처 (직접 받은 폴더 등). */
  from?: string;
}

export interface PluginSetup {
  /** 사용자에게 보이는 앱 이름. */
  app: string;
  /** PATH에서 찾을 명령. */
  command: string;
  /** PATH에 없을 때 볼 파일 (앱에 딸려 온 명령). "~/"는 홈 폴더. */
  places?: readonly string[];
  /** 지금 설치된 mshr 플러그인. 없으면 undefined. */
  installed(cli: AppCli): InstalledPlugin | undefined;
  /** 없으면 설치하고, 있으면 최신으로 맞춘다. 이미 등록된 출처는 바꾸지 않는다. */
  install(cli: AppCli, before: InstalledPlugin | undefined): void;
  /** 꺼 둔 플러그인을 켜는 법. */
  enableHint: string;
}

/** read 결과의 배열. 모양이 다르면 던진다: 없는 것으로 읽으면 설치된 것을 다시 설치하거나 출처를 바꾸게 된다. */
export function rowsOf(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some((row) => row === null || typeof row !== "object")) throw new Error("unexpected list format");
  return value as Record<string, unknown>[];
}
