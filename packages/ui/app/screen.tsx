import type { MapData } from "@mshr/core";
import type { RunItem } from "../src/contract.js";
import { MapScreen } from "./app.js";
import { Card } from "./card.js";
import type { Controls } from "./format.js";
import { Runs } from "./runs.js";

/**
 * 앱 안의 화면 셋. chat: 채팅 안의 짧은 요약. runs: 작업 목록. map: 실행 하나의 지도.
 * 무엇을 띄울지는 bridge.ts가 앱이 알려 준 자리(채팅 안인지 패널인지)와 사용자가 누른 것으로 정한다.
 */
export type ScreenName = "chat" | "runs" | "map";

export interface ScreenProps {
  name: ScreenName;
  data: MapData | null;
  runs: RunItem[] | null;
  controls: Controls;
  onOpenRun: (run: RunItem) => void;
  onOpenMap: (task?: string) => void;
}

export function Screen({ name, data, runs, controls, onOpenRun, onOpenMap }: ScreenProps) {
  if (name === "chat") return <Card data={data} controls={controls} onOpen={onOpenMap} />;
  if (name === "runs") return <Runs runs={runs} controls={controls} onOpen={onOpenRun} />;
  return <MapScreen data={data} controls={controls} />;
}
