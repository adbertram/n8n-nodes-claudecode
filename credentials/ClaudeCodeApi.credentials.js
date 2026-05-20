"use strict";

class ClaudeCodeApi {
	constructor() {
		this.name = "claudeCodeApi";
		this.displayName = "Claude Code";
		this.icon = "file:../nodes/ClaudeCode/claudecode.svg";
		this.documentationUrl = "https://docs.anthropic.com/en/docs/claude-code";
		this.properties = [
			{
				displayName: "Claude Binary Path",
				name: "claudePath",
				type: "string",
				default: "claude",
				required: true,
				description: "Command or absolute path for the Claude Code CLI binary.",
			},
			{
				displayName: "Run As User",
				name: "runAsUser",
				type: "string",
				default: "",
				description: "Optional OS user to run Claude as through sudo -u.",
			},
			{
				displayName: "API Key",
				name: "apiKey",
				type: "string",
				typeOptions: { password: true },
				default: "",
				description: "Optional Anthropic API key passed to Claude Code as ANTHROPIC_API_KEY.",
			},
		];
	}
}

module.exports = { ClaudeCodeApi };

