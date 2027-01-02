/** build-bridge.mjs가 마크다운을 글자 그대로 싣는다. */
declare module "*.md" {
  const text: string;
  export default text;
}
