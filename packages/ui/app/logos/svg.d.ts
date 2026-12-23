/** build-app.mjs가 SVG를 data URL로 싣는다. */
declare module "*.svg" {
  const url: string;
  export default url;
}
