import { expect, it } from "vitest";
import { writesIn } from "./shell-writes.js";

const writes = (command: string) => writesIn(command, "/work/shop").files.map((path) => path.replace("/work/shop/", ""));

it("finds the files a command says it writes", () => {
  expect(writes("cat > src/a.ts <<'EOF'\nconst f = (x) => x > b;\nrm c.ts\nEOF\necho done >> notes.md")).toEqual(["src/a.ts", "notes.md"]);
  expect(writes("cat <<-END >a.ts\n\tx > y\n\tEND\ntouch b.ts")).toEqual(["a.ts", "b.ts"]);
  expect(writes("printf x | tee -a 'my file.txt' \"b.txt\" >/dev/null 2>&1")).toEqual(["my file.txt", "b.txt"]);
  expect(writes("sed -i '' -e 's/a/b/' src/a.ts && perl -pi -e 's/a/b/' b.ts")).toEqual(expect.arrayContaining(["src/a.ts", "b.ts"]));
  expect(writes("mv a.ts lib/ && cp -r b.ts c.ts && git rm d.ts; rm -f e.ts")).toEqual(expect.arrayContaining(["a.ts", "lib/a.ts", "c.ts", "d.ts", "e.ts"]));
  expect(writes("pnpm test &> out.log")).toEqual(["out.log"]);
});

it("follows where the command goes", () => {
  expect(writes("cd web && echo a > a.ts\ncd ../api; echo b > b.ts")).toEqual(["web/a.ts", "api/b.ts"]);
  expect(writes("(cd web && echo a > a.ts); echo b > b.ts")).toEqual(["web/a.ts", "b.ts"]);
  expect(writes('cd "$DIR" && echo a > a.ts && echo b > /tmp/b.ts')).toEqual(["/tmp/b.ts"]);
  expect(writes("if true; then { rm a.ts; }; fi; for x in 1; do touch b.ts; done; rm {c,d}.ts")).toEqual(["a.ts", "b.ts"]);
});

it("tells where it ended", () => {
  const end = (command: string, cwd: string | undefined = "/work/shop") => writesIn(command, cwd).end;
  expect([end("ls"), end("cd web && ls"), end("(cd web; ls)"), end("cd $DIR"), end("cd - ; cd /tmp")]).toEqual(["/work/shop", "/work/shop/web", "/work/shop", undefined, "/tmp"]);
  expect(writesIn("touch a.ts /tmp/b.ts", undefined).files).toEqual(["/tmp/b.ts"]);
});

it("does not guess", () => {
  for (const command of ["cat a.ts | grep b", "sed -n 1,5p a.ts", "cp a.ts $OUT", "rm *.ts", "echo '> a.ts' # > b.ts", "node build.mjs", "git diff a.ts", "diff <(cat a.ts) b.ts", "echo 'open", "cat <<", ""]) {
    expect(writes(command), command).toEqual([]);
  }
});
