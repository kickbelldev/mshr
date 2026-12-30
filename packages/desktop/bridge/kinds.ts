/** 바뀐 파일을 무엇으로 보일까. */
export type Kind = "doc" | "table" | "image" | "file" | "code";

const KINDS: [Kind, string][] = [
  ["doc", "md markdown"],
  ["table", "csv tsv"],
  ["image", "png jpg jpeg gif webp bmp svg"],
  // 앱이 그리지 못해 다른 앱에서 연다.
  ["file", "pdf doc docx ppt pptx xls xlsx key pages numbers hwp hwpx odt ods odp rtf epub zip heic mp3 m4a wav mp4 mov webm"],
];
/** 저장소에서는 코드의 일부지만(requirements.txt, index.html), 저장소가 아닌 폴더에서는 읽거나 볼 결과다. */
const PLAIN: [Kind, string][] = [["doc", "txt"], ["file", "html htm"]];
const of = (kinds: [Kind, string][]) => new Map(kinds.flatMap(([kind, names]) => names.split(" ").map((name) => [name, kind] as const)));
const [ANYWHERE, OUTSIDE] = [of(KINDS), of(PLAIN)];

export const endOf = (path: string) => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
/** plain: Git 저장소가 아닌 폴더의 파일이다. */
export const kindOf = (path: string, plain: boolean): Kind => ANYWHERE.get(endOf(path)) ?? (plain ? OUTSIDE.get(endOf(path)) : undefined) ?? "code";
