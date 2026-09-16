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

function fakeContext({ credentials, options, continueOnFail = false, cancelSignal = new AbortController().signal }) {
	const parameters = { prompt: "hi", model: "sonnet", outputFormat: "text", options };
	return {
		getExecutionCancelSignal: () => cancelSignal,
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

async function waitForFile(file) {
	const deadline = Date.now() + 10000;
	while (!fs.existsSync(file) || fs.readFileSync(file, "utf8").trim() === "") {
		assert.ok(Date.now() < deadline, `${file} was never written`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

test("canceling the execution kills every process Claude Code started and the node settles", async () => {
	const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "claudecode-cancel-")), "pid");
	const controller = new AbortController();
	const context = fakeContext({
		credentials: { claudePath: writeScript(`sleep 300 & echo $! > "${marker}"; wait`) },
		options: {},
		cancelSignal: controller.signal,
	});

	const run = new ClaudeCode().execute.call(context);
	await waitForFile(marker);
	const canceledAt = Date.now();
	controller.abort();

	await assert.rejects(run, /Claude Code failed: the execution was canceled/);
	const elapsed = Date.now() - canceledAt;
	assert.ok(elapsed < 2000, `settled ${elapsed}ms after the cancel`);
	assert.throws(() => process.kill(Number(fs.readFileSync(marker, "utf8").trim()), 0), { code: "ESRCH" });
});

test("an execution canceled before the node runs starts no Claude Code process", async () => {
	const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "claudecode-precancel-")), "ran");
	const controller = new AbortController();
	controller.abort();
	const context = fakeContext({
		credentials: { claudePath: writeScript(`touch "${marker}"`) },
		options: {},
		cancelSignal: controller.signal,
	});

	await assert.rejects(new ClaudeCode().execute.call(context), /Claude Code failed: the execution was canceled/);
	assert.equal(fs.existsSync(marker), false);
});

// The helper leaves Claude Code's process group with setsid, so killing the group cannot
// reach it; it records its pid and keeps stdout open for 30s. The interpreter path is
// absolute and checked so a missing python cannot let the helper silently never start.
const PYTHON = "/usr/bin/python3";

function escapedHelper(marker) {
	assert.ok(fs.existsSync(PYTHON), `${PYTHON} is required`);
	return `${PYTHON} -c "import os,time; os.setsid(); open('${marker}','w').write(str(os.getpid())); time.sleep(30)" &`;
}

function markerFile(prefix) {
	return path.join(fs.mkdtempSync(path.join(os.tmpdir(), prefix)), "pid");
}

// The escaped helper must still be alive (it held the pipe when the node returned);
// the test then kills it.
function assertEscapedAndKill(t, marker) {
	assert.ok(fs.existsSync(marker), "the setsid helper started");
	const pid = Number(fs.readFileSync(marker, "utf8").trim());
	t.after(() => process.kill(pid, "SIGKILL"));
	process.kill(pid, 0);
}

test("the node returns after a timeout even when a descendant started its own session and holds the output", async (t) => {
	const marker = markerFile("claudecode-escaped-");
	const context = fakeContext({
		credentials: { claudePath: writeScript(`${escapedHelper(marker)} sleep 300`) },
		options: { timeout: 1 },
		continueOnFail: true,
	});
	const started = Date.now();
	const [[item]] = await new ClaudeCode().execute.call(context);
	const elapsed = Date.now() - started;
	assert.equal(item.json.timedOut, true);
	assert.ok(elapsed < 10000, `returned after ${elapsed}ms`);
	assertEscapedAndKill(t, marker);
});

test("after a normal exit the node returns Claude Code's output once the grace ends and kills a descendant still holding it", async () => {
	const marker = markerFile("claudecode-holder-");
	const context = fakeContext({
		credentials: { claudePath: writeScript(`(sleep 30; echo late) & echo $! > "${marker}"; echo early; exit 0`) },
		options: {},
	});
	const started = Date.now();
	const [[item]] = await new ClaudeCode().execute.call(context);
	const elapsed = Date.now() - started;
	assert.deepEqual(item.json, { result: "early" });
	assert.ok(elapsed >= 4500 && elapsed < 10000, `returned after ${elapsed}ms`);
	assert.throws(() => process.kill(Number(fs.readFileSync(marker, "utf8").trim()), 0), { code: "ESRCH" });
});

test("after a normal exit the node returns Claude Code's output even when a descendant started its own session and holds it", async (t) => {
	const marker = markerFile("claudecode-escaped-");
	const context = fakeContext({
		credentials: { claudePath: writeScript(`${escapedHelper(marker)} echo early; exit 0`) },
		options: {},
	});
	const started = Date.now();
	const [[item]] = await new ClaudeCode().execute.call(context);
	const elapsed = Date.now() - started;
	assert.deepEqual(item.json, { result: "early" });
	assert.ok(elapsed < 10000, `returned after ${elapsed}ms`);
	assertEscapedAndKill(t, marker);
});

test("a sandbox profile cannot be combined with Run As User, and environment variables must be strings", async () => {
	const withUser = fakeContext({ credentials: { claudePath: writeScript("exit 0"), runAsUser: "someone" }, options: { sandboxProfile: "(version 1)" } });
	await assert.rejects(new ClaudeCode().execute.call(withUser), /cannot be combined with Run As User/);
	const badEnv = fakeContext({ credentials: { claudePath: writeScript("exit 0") }, options: { environment: '{"HOME": 1}' } });
	await assert.rejects(new ClaudeCode().execute.call(badEnv), /Environment variable HOME must be a string/);
	const notObject = fakeContext({ credentials: { claudePath: writeScript("exit 0") }, options: { environment: "[1]" } });
	await assert.rejects(new ClaudeCode().execute.call(notObject), /must be a JSON object/);
});

test("the node stays running until a descendant holding its output exits within the grace", async () => {
	const context = fakeContext({ credentials: { claudePath: writeScript("(sleep 2; echo late) & echo early") }, options: {} });
	const started = Date.now();
	const [[item]] = await new ClaudeCode().execute.call(context);
	assert.equal(item.json.result, "early\nlate");
	assert.ok(Date.now() - started >= 1900);
});

// issue-manager's dispatch workflow sets these parameters by name
// (issue-manager/workflows/nodes.mjs harnessNode). n8n ignores a parameter the
// node no longer declares, so a rename here would silently run Claude Code
// unconfined and with the default timeout.
test("keeps every parameter issue-manager sets", () => {
	const { properties } = new ClaudeCode().description;
	const names = properties.map((entry) => entry.name);
	for (const name of ["prompt", "model", "customModel", "outputFormat"]) assert.ok(names.includes(name), name);
	const options = properties.find((entry) => entry.name === "options").options.map((option) => option.name);
	for (const name of ["workingDirectory", "sandboxProfile", "environment", "timeout", "dangerouslySkipPermissions"]) {
		assert.ok(options.includes(name), name);
	}
});
