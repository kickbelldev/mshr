/** 앱에 싣는 Node 프로그램은 이 한 파일로 묶인다. 앱이 띄우면 백본(main.ts)이고, 백본이 --lead로 띄우면 리드를 시작하는 프로그램(entities/lead/launch.ts), 에이전트가 --ask-tool로 부르면 도구를 써도 되는지 묻는 훅(entities/lead/ask-tool.ts)이다. */
const [first, ...rest] = process.argv.slice(2);
if (first === "--lead") await (await import("./entities/lead/launch.js")).runLead(rest);
else if (first === "--ask-tool") await (await import("./entities/lead/ask-tool.js")).askTool();
else await import("./main.js");

export {};
