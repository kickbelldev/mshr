/** 앱에 싣는 Node 프로그램은 이 한 파일로 묶인다. 앱이 띄우면 다리(main.ts)이고, 다리가 --lead로 띄우면 리드를 시작하는 프로그램(entities/lead/launch.ts)이다. */
const [first, ...rest] = process.argv.slice(2);
if (first === "--lead") await (await import("./entities/lead/launch.js")).runLead(rest);
else await import("./main.js");

export {};
