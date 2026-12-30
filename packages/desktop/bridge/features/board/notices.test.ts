import { expect, it } from "vitest";
import { Notices } from "./notices.js";
import type { Call, Group } from "./groups.js";

const list = (...works: [key: string, call?: Call][]) => [{ works: works.map(([key, call]) => ({ key, title: key, call })) }] as Group[];
const call = (id: string): Call => ({ id, what: "Done", says: `${id}!` });
const none = { show: [], gone: [] };

it("tells only what came up after the app opened, and only once", () => {
  const notices = new Notices();
  expect(notices.read(list(["a", call("done")], ["b"]))).toEqual(none);
  expect(notices.read(list(["a", call("done")], ["b", call("user:1")]))).toEqual({ show: [{ key: "b", title: "b · Done", body: "user:1!" }], gone: [] });
  expect(notices.read(list(["a", call("done")], ["b", call("user:1")]))).toEqual(none);
  expect(notices.read(list(["b", call("user:2")])).show).toHaveLength(1);
  // 목록에서 잠깐 빠졌다 돌아와도 새 일이 아니다.
  expect(notices.read(list(["a", call("done")], ["b", call("user:2")]))).toEqual(none);
});

it("takes the notice back once it is dealt with, and tells again the next time", () => {
  const notices = new Notices();
  notices.read(list(["a", call("done")]));
  expect(notices.read(list(["a"]))).toEqual({ show: [], gone: ["a"] });
  expect(notices.read(list(["a"]))).toEqual(none);
  expect(notices.read(list(["a", call("done")], ["new", call("user:1")])).show.map(({ key }) => key)).toEqual(["a", "new"]);
});
