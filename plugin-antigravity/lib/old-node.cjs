// bin/msh가 msh.mjs보다 먼저 읽는다 (node -r). Node.js가 오래되면 msh.mjs는 읽히지도 못하고 문법 오류만 남긴다.
// 버전만 보고 막지는 않는다: 24보다 낮아도 도는 것이 있어, 죽었을 때만 까닭을 알린다.
// 오래된 Node.js가 읽는 파일이라 옛 문법만 쓴다.
if (parseInt(process.versions.node, 10) < 24) {
  process.on("uncaughtException", function (error) {
    // 닫힌 파이프 같은 시스템 오류는 버전 탓이 아니다.
    if (error && error.syscall) console.error(error);
    else {
      console.error(
        "msh: this Node.js is too old (" + process.version + "). msh needs Node.js 24 or later.\n" +
        "  Install it from https://nodejs.org/en/download and then restart this app or terminal.\n" +
        "  Node.js used: " + process.execPath + "\n" +
        "  Error: " + error
      );
    }
    process.exit(1);
  });
}
