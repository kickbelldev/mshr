// 브라우저 진입점: window.mshrMap.mount(el, data, controls), window.mshrMap.connect(el, version) (MCP 앱 화면)
export { embedded } from "./markdown.js";
export { mount } from "./app.js";
export type { Controls } from "./app.js";
export { connect, MapState, serve } from "./bridge.js";
