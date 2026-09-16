"use strict";

const { spawn } = require("child_process");
const { NodeConnectionTypes, NodeOperationError } = require("n8n-workflow");

const SESSION_ID_PLACEHOLDER = "550e8400-e29b-41d4-a716-446655440000";
const OUTPUT_FORMAT_OPTIONS = [
	{ name: "Text", value: "text" },
	{ name: "JSON", value: "json" },
	{ name: "Stream JSON", value: "stream-json" },
];
const MODEL_OPTIONS = [
	{ name: "Sonnet", value: "sonnet" },
	{ name: "Opus", value: "opus" },
	{ name: "Haiku", value: "haiku" },
	{ name: "Custom", value: "custom" },
];
const EFFORT_OPTIONS = ["low", "medium", "high", "xhigh", "max"].map((value) => ({ name: value, value }));
const PERMISSION_MODE_OPTIONS = [
	{ name: "Accept Edits", value: "acceptEdits" },
	{ name: "Auto", value: "auto" },
	{ name: "Bypass Permissions", value: "bypassPermissions" },
	{ name: "Default", value: "default" },
	{ name: "Don't Ask", value: "dontAsk" },
	{ name: "Plan", value: "plan" },
];
const ADVANCED_OPTION_SPECS = [
	stringOption("Working Directory", "workingDirectory", "Directory to run Claude Code from.", {
		placeholder: "/path/to/project",
	}),
	textareaOption("System Prompt", "systemPrompt", "System prompt to use for the session.", {
		flag: "--system-prompt",
	}),
	textareaOption("Append System Prompt", "appendSystemPrompt", "Text to append to the default system prompt.", {
		flag: "--append-system-prompt",
	}),
	stringOption("Agent", "agent", "Agent for the current session.", {
		placeholder: "reviewer",
		flag: "--agent",
	}),
	jsonOption("Agents JSON", "agentsJson", "JSON object defining custom agents.", {
		flag: "--agents",
	}),
	stringOption("Session ID", "sessionId", "Use a specific session ID for the conversation.", {
		placeholder: SESSION_ID_PLACEHOLDER,
		flag: "--session-id",
	}),
	stringOption("Resume Session ID", "resumeSessionId", "Resume a conversation by session ID.", {
		placeholder: SESSION_ID_PLACEHOLDER,
		flag: "--resume",
	}),
	booleanOption("Continue Last Session", "continueSession", "Continue the most recent conversation in the working directory.", {
		flag: "--continue",
	}),
	booleanOption("Fork Session", "forkSession", "Create a new session ID when resuming.", {
		flag: "--fork-session",
	}),
	optionsOption("Permission Mode", "permissionMode", "Permission mode to use for the session.", PERMISSION_MODE_OPTIONS, {
		default: "default",
		flag: "--permission-mode",
		skipValue: "default",
	}),
	optionsOption("Effort", "effort", "Reasoning effort level for the current session.", EFFORT_OPTIONS, {
		default: "high",
		flag: "--effort",
	}),
	stringOption("Allowed Tools", "allowedTools", "Comma or space-separated tool names to allow.", {
		placeholder: "Bash(git *) Edit",
		flag: "--allowedTools",
	}),
	stringOption("Disallowed Tools", "disallowedTools", "Comma or space-separated tool names to deny.", {
		placeholder: "Bash(rm *) Write",
		flag: "--disallowedTools",
	}),
	stringOption("Tools", "tools", 'Built-in tools to use. Use "" to disable tools or "default" to enable all tools.', {
		placeholder: "Bash,Edit,Read",
		flag: "--tools",
	}),
	textareaOption("Add Directories", "addDir", "One directory per line to allow tool access to.", {
		placeholder: "/path/to/project\n/path/to/other",
		flag: "--add-dir",
		mode: "lines",
	}),
	jsonOption("JSON Schema", "jsonSchema", "JSON Schema for structured output validation.", {
		flag: "--json-schema",
	}),
	textareaOption("MCP Config", "mcpConfig", "One config path or compact JSON string per line.", {
		placeholder: "/path/to/mcp-config.json",
		flag: "--mcp-config",
		mode: "lines",
	}),
	booleanOption("Strict MCP Config", "strictMcpConfig", "Only use MCP servers from MCP Config.", {
		flag: "--strict-mcp-config",
	}),
	stringOption("Fallback Model", "fallbackModel", "Fallback model when the default model is overloaded.", {
		placeholder: "haiku",
		flag: "--fallback-model",
	}),
	numberOption("Max Budget (USD)", "maxBudgetUsd", "Maximum dollar amount to spend on API calls. Zero disables the limit.", {
		typeOptions: { minValue: 0.01, numberStepSize: 0.01 },
		default: 0,
		flag: "--max-budget-usd",
		mode: "positive-number",
	}),
	numberOption("Timeout (Seconds)", "timeout", "Command execution timeout.", {
		typeOptions: { minValue: 10, maxValue: 3600 },
		default: 300,
	}),
	booleanOption("Bare Mode", "bare", "Use Claude Code bare mode.", {
		flag: "--bare",
	}),
	booleanOption("No Session Persistence", "noSessionPersistence", "Disable session persistence.", {
		flag: "--no-session-persistence",
	}),
	booleanOption("Dangerously Skip Permissions", "dangerouslySkipPermissions", "Bypass all permission checks.", {
		flag: "--dangerously-skip-permissions",
	}),
	booleanOption("Verbose", "verbose", "Enable verbose output.", {
		flag: "--verbose",
	}),
	textareaOption(
		"Sandbox Profile",
		"sandboxProfile",
		"macOS sandbox-exec profile (SBPL). When set, Claude Code runs under /usr/bin/sandbox-exec with this profile, so it can write only where the profile allows.",
		{ placeholder: "(version 1)\n(deny default)\n..." },
	),
	jsonOption("Environment Variables", "environment", "JSON object of environment variables for Claude Code, applied after the credential's own variables.", {
		placeholder: '{"HOME": "/path/to/run/home"}',
	}),
];
// How long a CLI that has exited may keep its stdout/stderr open through a descendant
// before that descendant's process group is killed.
const CLOSE_GRACE_MS = 5000;
const OUTPUT_FORMATTERS = {
	text(stdout) {
		return { result: stdout.trim() };
	},
	json(stdout, itemIndex, node) {
		const parsed = parseJson(stdout, itemIndex, node);
		if (!isPlainObject(parsed)) {
			throw new NodeOperationError(node, `Expected Claude Code JSON output to be one object, got ${describeValue(parsed)}`, {
				itemIndex,
			});
		}
		return parsed;
	},
	"stream-json"(stdout, itemIndex, node) {
		const lines = splitLines(stdout);
		if (lines.length === 0) {
			throw new NodeOperationError(node, "Expected Claude Code stream-json output to contain JSON lines", { itemIndex });
		}
		return { events: lines.map((line) => parseJson(line, itemIndex, node)), eventCount: lines.length };
	},
};
const OPTION_APPENDERS = {
	flag: appendFlagOptionArgs,
	"positive-number": appendPositiveNumberOptionArgs,
	lines: appendLineOptionArgs,
	scalar: appendScalarOptionArgs,
};

class ClaudeCode {
	constructor() {
		this.description = {
			displayName: "Claude Code",
			name: "claudeCode",
			icon: "file:claudecode.svg",
			group: ["transform"],
			version: 1,
			subtitle: '={{$parameter["model"]}}',
			description: "Run a Claude Code prompt from n8n.",
			defaults: { name: "Claude Code" },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			usableAsTool: true,
			credentials: [{ name: "claudeCodeApi", required: true }],
			properties: [
				{
					displayName: "Prompt",
					name: "prompt",
					type: "string",
					typeOptions: { rows: 6 },
					default: "",
					required: true,
					description: "Prompt to send to Claude Code.",
				},
				{
					displayName: "Model",
					name: "model",
					type: "options",
					noDataExpression: true,
					options: MODEL_OPTIONS,
					default: "sonnet",
					description: "Claude model alias or custom model ID.",
				},
				{
					displayName: "Custom Model ID",
					name: "customModel",
					type: "string",
					default: "",
					required: true,
					displayOptions: { show: { model: ["custom"] } },
					description: "Full Claude model ID.",
					placeholder: "claude-sonnet-4-6",
				},
				{
					displayName: "Output Format",
					name: "outputFormat",
					type: "options",
					noDataExpression: true,
					options: OUTPUT_FORMAT_OPTIONS,
					default: "text",
					description: "Claude Code output format.",
				},
				{
					displayName: "Options",
					name: "options",
					type: "collection",
					placeholder: "Add Option",
					default: {},
					options: ADVANCED_OPTION_SPECS.map(toNodeOption),
				},
			],
		};

		this.methods = {
			credentialTest: {
				async claudeCodeApiTest(credential) {
					const { claudePath, runAsUser } = readCredentials(credential.data);

					try {
						const stdout = await runCommand(claudePath, runAsUser, ["--version"], {
							timeout: 10000,
							env: process.env,
							sandboxProfile: "",
							// A credential test is not part of an execution, so nothing cancels it.
							cancelSignal: new AbortController().signal,
						});
						return {
							status: "OK",
							message: `Claude Code ${stdout.trim()}`,
						};
					} catch (error) {
						return {
							status: "Error",
							message: error.message,
						};
					}
				},
			},
		};
	}

	async execute() {
		const items = this.getInputData();
		const returnData = [];
		const cancelSignal = this.getExecutionCancelSignal();
		if (!cancelSignal) {
			throw new Error("n8n did not provide the execution cancel signal");
		}

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const credentials = readCredentials(await this.getCredentials("claudeCodeApi"));
				const options = this.getNodeParameter("options", itemIndex);
				assertPlainObject(options, "Options", itemIndex, this.getNode());

				const prompt = this.getNodeParameter("prompt", itemIndex);
				const model = this.getNodeParameter("model", itemIndex);
				const outputFormat = this.getNodeParameter("outputFormat", itemIndex);
				const customModel = model === "custom" ? this.getNodeParameter("customModel", itemIndex) : "";
				const args = buildClaudeArgs({
					prompt,
					model,
					customModel,
					outputFormat,
					options,
				});
				const stdout = await runCommand(credentials.claudePath, credentials.runAsUser, args, {
					timeout: secondsToMs(readNumberOption(options.timeout, "Timeout", 300)),
					env: { ...buildEnvironment(credentials), ...readEnvironmentOption(options.environment) },
					cwd: optionalText(options.workingDirectory, "Working Directory"),
					sandboxProfile: optionalText(options.sandboxProfile, "Sandbox Profile"),
					cancelSignal,
				});

				returnData.push({
					json: formatOutput(stdout, outputFormat, itemIndex, this.getNode()),
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				if (!this.continueOnFail()) {
					throw error;
				}

				returnData.push({
					// A failed run keeps what the CLI printed and how it ended, so a caller that
					// continues on failure can still tell a refusal from a crash.
					json: { error: error.message, ...error.process },
					pairedItem: { item: itemIndex },
				});
			}
		}

		return [returnData];
	}
}

function buildClaudeArgs({ prompt, model, customModel, outputFormat, options }) {
	const args = ["--print", "--model", model === "custom" ? requiredText(customModel, "Custom Model ID") : model];

	if (outputFormat !== "text") {
		args.push("--output-format", outputFormat);
	}

	for (const spec of ADVANCED_OPTION_SPECS) {
		appendOptionArgs(args, spec, options[spec.name]);
	}

	args.push(requiredText(prompt, "Prompt"));
	return args;
}

function appendOptionArgs(args, spec, value) {
	if (!spec.flag || value === undefined || value === null || value === "") {
		return;
	}

	const appendOption = OPTION_APPENDERS[spec.mode];
	if (!appendOption) {
		throw new Error(`Unsupported option mode: ${spec.mode}`);
	}

	appendOption(args, spec, value);
}

function appendFlagOptionArgs(args, spec, value) {
	if (value !== true && value !== false) {
		throw new Error(`${spec.displayName} must be a boolean`);
	}
	if (value) {
		args.push(spec.flag);
	}
}

function appendPositiveNumberOptionArgs(args, spec, value) {
	if (typeof value !== "number") {
		throw new Error(`${spec.displayName} must be a number`);
	}
	if (value > 0) {
		args.push(spec.flag, String(value));
	}
}

function appendLineOptionArgs(args, spec, value) {
	if (typeof value !== "string") {
		throw new Error(`${spec.displayName} must be a string`);
	}
	for (const entry of splitLines(value)) {
		args.push(spec.flag, entry);
	}
}

function appendScalarOptionArgs(args, spec, value) {
	const argument = spec.type === "json" ? formatJsonOptionArgument(spec, value) : requiredText(value, spec.displayName);
	if (argument !== "" && argument !== spec.skipValue) {
		args.push(spec.flag, argument);
	}
}

function formatJsonOptionArgument(spec, value) {
	if (typeof value === "string") {
		return value.trim();
	}
	const serialized = JSON.stringify(value);
	if (serialized === undefined) {
		throw new Error(`${spec.displayName} must be valid JSON`);
	}
	return serialized;
}

function runCommand(claudePath, runAsUser, claudeArgs, options) {
	const { sandboxProfile } = options;
	if (textIsSet(sandboxProfile) && textIsSet(runAsUser)) {
		throw new Error("Sandbox Profile cannot be combined with Run As User");
	}
	const spawnOptions = {
		env: options.env,
		stdio: ["ignore", "pipe", "pipe"],
		// Its own process group, so a timeout reaches every descendant Claude Code started.
		detached: true,
	};
	if (textIsSet(options.cwd)) {
		spawnOptions.cwd = options.cwd;
	}

	const { executable, args } = commandLine(claudePath, runAsUser, sandboxProfile, claudeArgs);
	const { cancelSignal } = options;
	if (cancelSignal.aborted) {
		throw new Error(`Claude Code failed: the execution was canceled`);
	}
	return new Promise((resolve, reject) => {
		const child = spawn(executable, args, spawnOptions);
		const stdout = [];
		const stderr = [];
		let timedOut = false;
		let canceled = false;
		let closeGrace = null;
		const killGroup = () => {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch (error) {
				if (error.code !== "ESRCH") {
					throw error;
				}
			}
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, options.timeout);
		const failure = (message, exitCode) => {
			const error = new Error(message);
			error.process = {
				exitCode,
				stdout: Buffer.concat(stdout).toString(),
				stderr: Buffer.concat(stderr).toString(),
				timedOut,
			};
			return error;
		};

		// n8n aborts this signal when the execution is canceled; the CLI's process group
		// goes with it, so a canceled execution leaves nothing running.
		const cancel = () => {
			canceled = true;
			killGroup();
			child.stdout.destroy();
			child.stderr.destroy();
		};
		cancelSignal.addEventListener("abort", cancel, { once: true });

		child.stdout.on("data", (chunk) => stdout.push(chunk));
		child.stderr.on("data", (chunk) => stderr.push(chunk));
		child.on("error", (error) => {
			clearTimeout(timer);
			clearTimeout(closeGrace);
			cancelSignal.removeEventListener("abort", cancel);
			reject(failure(`Claude Code failed: ${error.message}`, null));
		});
		child.on("exit", () => {
			// A descendant can keep the output pipes open after the CLI exits, even one
			// that left the process group by starting its own session. After the grace
			// the group is killed and the pipes are released, so the node returns
			// whatever an escaped descendant does.
			closeGrace = setTimeout(() => {
				killGroup();
				child.stdout.destroy();
				child.stderr.destroy();
			}, CLOSE_GRACE_MS);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			clearTimeout(closeGrace);
			cancelSignal.removeEventListener("abort", cancel);
			const stdoutText = Buffer.concat(stdout).toString();
			const stderrText = Buffer.concat(stderr).toString();
			if (canceled) {
				reject(failure(`Claude Code failed: the execution was canceled`, code));
				return;
			}
			if (timedOut) {
				reject(failure(`Claude Code failed: timed out after ${options.timeout / 1000}s`, code));
				return;
			}
			if (code !== 0) {
				const detail = textIsSet(stderrText) ? stderrText.trim() : stdoutText.trim();
				reject(failure(`Claude Code failed: exit code ${code}${detail ? `\n${detail}` : ""}`, code));
				return;
			}

			resolve(stdoutText);
		});
	});
}

function commandLine(claudePath, runAsUser, sandboxProfile, claudeArgs) {
	if (textIsSet(sandboxProfile)) {
		return { executable: "/usr/bin/sandbox-exec", args: ["-p", sandboxProfile, claudePath, ...claudeArgs] };
	}
	if (textIsSet(runAsUser)) {
		return { executable: "sudo", args: ["-u", runAsUser, claudePath, ...claudeArgs] };
	}
	return { executable: claudePath, args: claudeArgs };
}

function readEnvironmentOption(value) {
	if (value === undefined || value === null || value === "") {
		return {};
	}
	const parsed = typeof value === "string" ? JSON.parse(value) : value;
	if (!isPlainObject(parsed)) {
		throw new Error("Environment Variables must be a JSON object");
	}
	for (const [name, entry] of Object.entries(parsed)) {
		if (typeof entry !== "string") {
			throw new Error(`Environment variable ${name} must be a string`);
		}
	}
	return parsed;
}

function formatOutput(stdout, outputFormat, itemIndex, node) {
	const formatter = OUTPUT_FORMATTERS[outputFormat];
	if (!formatter) {
		throw new NodeOperationError(node, `Unsupported output format: ${outputFormat}`, { itemIndex });
	}
	return formatter(stdout, itemIndex, node);
}

function parseJson(value, itemIndex, node) {
	try {
		return JSON.parse(value);
	} catch (error) {
		throw new NodeOperationError(node, `Claude Code returned invalid JSON: ${error.message}`, { itemIndex });
	}
}

function buildEnvironment({ apiKey, oauthToken, configDir }) {
	const env = { ...process.env };
	if (textIsSet(configDir)) {
		env.CLAUDE_CONFIG_DIR = configDir;
	}
	if (textIsSet(apiKey)) {
		env.ANTHROPIC_API_KEY = apiKey;
	}
	if (textIsSet(oauthToken)) {
		env.CLAUDE_CODE_OAUTH_TOKEN = oauthToken;
	}
	return env;
}

function readCredentials(credentials) {
	return {
		claudePath: requiredText(credentials.claudePath, "Claude Binary Path"),
		runAsUser: optionalText(credentials.runAsUser, "Run As User"),
		apiKey: optionalText(credentials.apiKey, "API Key"),
		oauthToken: optionalText(credentials.oauthToken, "OAuth Token"),
		configDir: optionalText(credentials.configDir, "Config Directory"),
	};
}

function requiredText(value, label) {
	if (typeof value !== "string" || value.trim() === "") {
		throw new Error(`${label} is required`);
	}
	return value;
}

function optionalText(value, label) {
	if (value === undefined || value === null || value === "") {
		return "";
	}
	if (typeof value !== "string") {
		throw new Error(`${label} must be a string`);
	}
	return value;
}

function readNumberOption(value, label, defaultValue) {
	if (value === undefined || value === null || value === "") {
		return defaultValue;
	}
	if (typeof value !== "number") {
		throw new Error(`${label} must be a number`);
	}
	return value;
}

function secondsToMs(value) {
	return value * 1000;
}

function assertPlainObject(value, label, itemIndex, node) {
	if (!isPlainObject(value)) {
		throw new NodeOperationError(node, `${label} must be an object`, { itemIndex });
	}
}

function isPlainObject(value) {
	return value !== null && !Array.isArray(value) && typeof value === "object";
}

function describeValue(value) {
	if (value === null) {
		return "null";
	}
	if (Array.isArray(value)) {
		return "array";
	}
	return typeof value;
}

function splitLines(value) {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

function textIsSet(value) {
	return typeof value === "string" && value.trim() !== "";
}

function toNodeOption(spec) {
	const { flag, mode, skipValue, ...option } = spec;
	return option;
}

function stringOption(displayName, name, description, overrides = {}) {
	return optionDefinition("string", displayName, name, description, "", overrides);
}

function textareaOption(displayName, name, description, overrides = {}) {
	return optionDefinition("string", displayName, name, description, "", {
		typeOptions: { rows: 4 },
		...overrides,
	});
}

function jsonOption(displayName, name, description, overrides = {}) {
	return optionDefinition("json", displayName, name, description, "", overrides);
}

function booleanOption(displayName, name, description, overrides = {}) {
	return optionDefinition("boolean", displayName, name, description, false, {
		mode: "flag",
		...overrides,
	});
}

function numberOption(displayName, name, description, overrides = {}) {
	return optionDefinition("number", displayName, name, description, 0, overrides);
}

function optionsOption(displayName, name, description, options, overrides = {}) {
	return optionDefinition("options", displayName, name, description, "", {
		noDataExpression: true,
		options,
		...overrides,
	});
}

function optionDefinition(type, displayName, name, description, defaultValue, overrides) {
	return {
		mode: "scalar",
		type,
		displayName,
		name,
		description,
		default: defaultValue,
		...overrides,
	};
}

module.exports = { ClaudeCode };
