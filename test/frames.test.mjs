/* oxlint-disable typescript/no-floating-promises */
import assert from "node:assert/strict";
import test from "node:test";

import { parseFrames, rpcPartBodies } from "../dist/index.js";

/** One frame: the marker counts the newline after it, so payload length + 1. */
function frame(payload) {
	return `${payload.length + 1}\n${payload}`;
}

test("parseFrames reads consecutive length-prefixed frames", () => {
	const raw = `)]}'\n${frame('["a"]')}${frame('["b","c"]')}`;
	assert.deepEqual(parseFrames(raw), ["a", "b", "c"]);
});

test("parseFrames ignores the XSSI prefix and a missing prefix", () => {
	assert.deepEqual(parseFrames(`${frame("[1]")}`), [1]);
	assert.deepEqual(parseFrames(`)]}'${frame('["x"]')}`), ["x"]);
});

test("parseFrames stops on an incomplete frame", () => {
	const raw = `${frame('["complete"]')}99\n["truncated"`;
	assert.deepEqual(parseFrames(raw), ["complete"]);
});

test("parseFrames skips frames that are not JSON", () => {
	const raw = `${frame("not json")}${frame('["kept"]')}`;
	assert.deepEqual(parseFrames(raw), ["kept"]);
});

test("rpcPartBodies decodes the part body for one rpcid", () => {
	const part = JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify({ ok: true })]]);
	const other = JSON.stringify([["wrb.fr", "other", JSON.stringify({ ok: false })]]);
	const raw = `${frame(part)}${frame(other)}`;
	assert.deepEqual(rpcPartBodies(raw, "otAQ7b"), [{ ok: true }]);
	assert.deepEqual(rpcPartBodies(raw, "missing"), []);
});
