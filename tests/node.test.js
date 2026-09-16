"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ClaudeCode } = require("../nodes/ClaudeCode/ClaudeCode.node.js");

function writeScript(body) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claudecode-test-"));
	const file = path.join(dir, "fake-claude");
	fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	return file;
}

function fakeContext({ credentials, options, continueOnFail = false }) {
	const parameters = { prompt: "hi", model: "sonnet", outputFormat: "text", options };
	return {
		getInputData: () => [{ json: {} }],
		getCredentials: async () => credentials,
		getNodeParameter: (name) => {
			if (!(name in parameters)) {
				throw new Error(`Unexpected parameter ${name}`);
			}
			return parameters[name];
		},
		continueOnFail: () => continueOnFail,
		getNode: () => ({ name: "test" }),
	};
}

test("environment variables are applied after the credential's", async () => {
	const context = fakeContext({
		credentials: { claudePath: writeScript('printf "%s|%s" "$CLAUDE_CONFIG_DIR" "$CLAUDE_CODE_OAUTH_TOKEN"'), configDir: "/cred/home", oauthToken: "tok" },
		options: { environment: '{"CLAUDE_CONFIG_DIR": "/run/home"}' },
	});

	const [[item]] = await new ClaudeCode().execute.call(context);

	assert.equal(item.json.result, "/run/home|tok");
});

test("a failed run keeps its exit code and both streams when continuing on failure", async () => {
	const context = fakeContext({
		credentials: { claudePath: writeScript("printf out; printf err >&2; exit 2") },
		options: {},
		continueOnFail: true,
	});

	const [[item]] = await new ClaudeCode().execute.call(context);

	assert.deepEqual(
		{ exitCode: item.json.exitCode, stdout: item.json.stdout, stderr: item.json.stderr, timedOut: item.json.timedOut },
		{ exitCode: 2, stdout: "out", stderr: "err", timedOut: false },
	);
});

test("a sandbox profile confines where Claude Code may write", async (t) => {
	if (process.platform !== "darwin") {
		t.skip("sandbox-exec is macOS only");
		return;
	}
	const allowed = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claudecode-allowed-")));
	const denied = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claudecode-denied-")));
	const profile = [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		`(allow file-write* (subpath "${allowed}") (literal "/dev/null"))`,
	].join("\n");
	const context = fakeContext({
		credentials: { claudePath: writeScript(`touch "${allowed}/ok"; touch "${denied}/no"; exit 0`) },
		options: { sandboxProfile: profile },
	});

	await new ClaudeCode().execute.call(context);

	assert.equal(fs.existsSync(path.join(allowed, "ok")), true);
	assert.equal(fs.existsSync(path.join(denied, "no")), false);
});

test("a timeout kills every process Claude Code started", async () => {
	const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "claudecode-grandchild-")), "pid");
	const context = fakeContext({
		credentials: { claudePath: writeScript(`sleep 300 & echo $! > "${marker}"; wait`) },
		options: { timeout: 1 },
		continueOnFail: true,
	});

	const [[item]] = await new ClaudeCode().execute.call(context);

	assert.equal(item.json.timedOut, true);
	assert.throws(() => process.kill(Number(fs.readFileSync(marker, "utf8").trim()), 0), { code: "ESRCH" });
});
