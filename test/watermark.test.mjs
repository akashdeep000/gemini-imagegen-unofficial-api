/* oxlint-disable typescript/no-floating-promises */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PNG } from "pngjs";

import { removeVisibleWatermark } from "../dist/index.js";

const FIXTURE = readFileSync(new URL("./fixtures/watermarked-blue.png", import.meta.url));
const BLUE = [20, 80, 200];

function solidBluePng() {
	const png = new PNG({ width: 512, height: 512 });
	for (let i = 0; i < png.data.length; i += 4) {
		png.data[i] = BLUE[0];
		png.data[i + 1] = BLUE[1];
		png.data[i + 2] = BLUE[2];
		png.data[i + 3] = 255;
	}
	return PNG.sync.write(png, { colorType: 2, inputColorType: 6, inputHasAlpha: true });
}

function maxChannelDiff(png) {
	let max = 0;
	for (let y = 441; y < 477; y++) {
		for (let x = 441; x < 477; x++) {
			const i = (y * 512 + x) * 4;
			for (let channel = 0; channel < 3; channel++) {
				max = Math.max(max, Math.abs(png.data[i + channel] - BLUE[channel]));
			}
		}
	}
	return max;
}

test("removes the visible sparkle from a watermarked PNG", async () => {
	const result = await removeVisibleWatermark(FIXTURE);
	assert.equal(result.removed, true);

	const before = maxChannelDiff(PNG.sync.read(FIXTURE));
	const after = maxChannelDiff(PNG.sync.read(result.data));
	// The adaptive residual pass is not bit-exact on synthetic flat colours,
	// but it must remove almost all of the sparkle.
	assert.ok(after <= 20, `watermark region still differs by ${after}`);
	assert.ok(after < before / 5, `sparkle barely changed (${before} -> ${after})`);
});

test("returns a clean PNG byte-for-byte unchanged", async () => {
	const clean = solidBluePng();
	const result = await removeVisibleWatermark(clean);
	assert.equal(result.removed, false);
	assert.equal(result.data, clean);
});

test("returns non-PNG data unchanged", async () => {
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
	const result = await removeVisibleWatermark(jpeg);
	assert.equal(result.removed, false);
	assert.equal(result.data, jpeg);
});
