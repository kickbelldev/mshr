import { mshCommand, type NodeSpec, type PatchOp } from "@mshr/core";
import { parse as parseYaml } from "yaml";
import { recommendedIndex, type parseCli } from "./argv.js";
import { list, needId, readInput, UsageError } from "./input.js";

export function editOps(command: string, rest: string[], values: ReturnType<typeof parseCli>["values"]): PatchOp[] {
  let ops: PatchOp[];
  if (command === "add") {
    const id = needId(rest);
    const node: NodeSpec = {};
    if (values.run !== undefined) node.run = values.run;
    if (values.agent !== undefined) node.agent = values.agent;
    if (values.approve !== undefined) node.approve = values.approve;
    if (values.option !== undefined) node.options = values.option;
    if (values.recommend !== undefined) node.recommend = values.option![recommendedIndex(values)!];
    if (values.needs !== undefined) node.needs = list(values.needs);
    if (values.inputs !== undefined) node.inputs = values.inputs;
    if (values.outputs !== undefined) node.outputs = values.outputs;
    if (values["env-inputs"] !== undefined) node.envInputs = values["env-inputs"].flatMap((v) => list(v));
    if (values.cwd !== undefined) node.cwd = values.cwd;
    if (values.timeout !== undefined) node.timeout = Number(values.timeout);
    if (values.runner !== undefined) node.runner = values.runner;
    if (values.model !== undefined) node.model = values.model;
    if (values.web !== undefined) node.web = values.web;
    if (values["max-age"] !== undefined) node.maxAge = values["max-age"];
    if (values.skills !== undefined) node.skills = values.skills.flatMap((v) => list(v));
    if (values.team !== undefined) node.team = values.team;
    if (values.role !== undefined) node.role = values.role;
    if (values.review !== undefined) node.review = values.review;
    if (values.retries !== undefined) node.retries = Number(values.retries);
    if (values.fixes !== undefined) node.fixes = values.fixes.flatMap((v) => list(v));
    if (values.fingerprint !== undefined) node.fingerprint = values.fingerprint as NodeSpec["fingerprint"];
    ops = [{ op: values.replace ? "replace" : "add", id, node }];
  } else if (command === "assign") {
    const id = needId(rest);
    if (!values.team && !values.lead) throw new UsageError(`usage: ${mshCommand("assign")} <node> --team <t> [--role r] | --lead`);
    ops = [{ op: "assign", id, team: values.lead ? null : values.team!, ...(values.role !== undefined ? { role: values.role || null } : {}) }];
  } else if (command === "team") {
    const [sub, name] = rest;
    if (!name || (sub !== "add" && sub !== "rm" && sub !== "merge")) {
      throw new UsageError(`usage: ${mshCommand("team")} add <name> [--owns glob]... [--runner r] | ${mshCommand("team")} rm <name> | ${mshCommand("team")} merge <name> --into <t>`);
    }
    if (sub === "merge" && !values.into) throw new UsageError(`usage: ${mshCommand("team")} merge <name> --into <t>`);
    // 팀 합치기와 지우기는 세션 규칙이 걸려 있어 core가 검사부터 기록까지 한 잠금 안에서 한다.
    ops = sub === "add" ? [{ op: "team", name, team: { ...(values.owns ? { owns: values.owns } : {}), ...(values.runner ? { runner: values.runner } : {}) } }] : [];
  } else if (command === "rm") {
    if (rest.length === 0) needId(rest);
    ops = rest.map((id) => ({ op: "remove", id }));
  } else if (command === "dep") {
    if (values.needs === undefined) throw new UsageError("missing --needs");
    ops = [{ op: "rewire", id: needId(rest), needs: list(values.needs) }];
  } else if (command === "rerun") {
    if (rest.length === 0) needId(rest);
    ops = rest.map((id) => ({ op: "rerun", id, ...(values.note ? { note: values.note } : {}) }));
  } else {
    const parsed = parseYaml(readInput(rest[0] ?? "-")) as PatchOp[] | { ops: PatchOp[] };
    ops = Array.isArray(parsed) ? parsed : parsed?.ops;
    if (!Array.isArray(ops)) throw new UsageError("patch must be a list of ops");
  }
  return ops;
}
