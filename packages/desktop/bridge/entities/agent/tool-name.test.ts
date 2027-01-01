import { expect, it } from "vitest";
import { serviceName, toolName } from "./tool-name.js";

it("calls a connected tool by its service, wherever the connection came from", () => {
  const named = (tool: string) => Object.values(toolName(tool));
  expect(named("mcp__gmail__send_message")).toEqual(["Gmail", "send_message"]);
  expect(named("mcp__claude_ai_Google_Drive__search_files")).toEqual(["Google Drive", "search_files"]);
  expect(named("mcp__plugin_slack_slack__post")).toEqual(["Slack", "post"]);
  expect(named("mcp__my-server__do__it")).toEqual(["My-server", "do__it"]);
});

it("calls a service the same whether it comes from its own name or from a tool", () => {
  expect(["claude.ai Google Drive", "plugin:slack:slack", "gmail"].map(serviceName)).toEqual(["Google Drive", "Slack", "Gmail"]);
});
