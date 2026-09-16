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
				displayName: "Config Directory",
				name: "configDir",
				type: "string",
				default: "",
				placeholder: "/Users/adam/.claude",
				description: "Optional directory passed as CLAUDE_CONFIG_DIR. Holds settings, agents, and credentials.",
			},
			{
				displayName: "Run As User",
				name: "runAsUser",
				type: "string",
				default: "",
				description: "Optional OS user to run Claude as through sudo -u.",
			},
			{
				displayName: "OAuth Token",
				name: "oauthToken",
				type: "string",
				typeOptions: { password: true },
				default: "",
				description: "Optional long-lived token from `claude setup-token`, passed as CLAUDE_CODE_OAUTH_TOKEN. Required when n8n cannot reach the login keychain.",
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

