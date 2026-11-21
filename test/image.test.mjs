/* oxlint-disable typescript/no-floating-promises */
import assert from "node:assert/strict";
import test from "node:test";

import {
	aspectCropSuffix,
	imageFullResUrl,
	parseAspectRatio,
	sniffImage,
	stripPngMetadata,
	UsageError,
} from "../dist/index.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const crc = Buffer.alloc(4); // CRC is not validated by the parser
	return Buffer.concat([length, Buffer.from(type, "ascii"), data, crc]);
}

function fakePng(width, height) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // truecolor
	return Buffer.concat([
		PNG_SIGNATURE,
		chunk("IHDR", ihdr),
		chunk("tEXt", Buffer.from("Comment\0hello")),
		chunk("caBX", Buffer.from("fake-c2pa-manifest")),
		chunk("IDAT", Buffer.from([1, 2, 3, 4])),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

test("parseAspectRatio reduces common ratios", () => {
	assert.deepEqual(parseAspectRatio("16:9"), { width: 16, height: 9 });
	assert.deepEqual(parseAspectRatio("1920x1080"), { width: 16, height: 9 });
	assert.deepEqual(parseAspectRatio(" 1 / 1 "), { width: 1, height: 1 });
	assert.deepEqual(parseAspectRatio("9x16"), { width: 9, height: 16 });
});

test("parseAspectRatio rejects invalid input", () => {
	for (const input of ["", "16", "16:", "a:b", "0:9", "-16:9", "16:0"]) {
		assert.throws(() => parseAspectRatio(input), UsageError);
	}
});

test("aspectCropSuffix fits the largest crop inside the source", () => {
	assert.equal(aspectCropSuffix(1408, 768, { width: 16, height: 9 }), "=w1365-h768-c");
	assert.equal(aspectCropSuffix(1408, 768, { width: 1, height: 1 }), "=w768-h768-c");
	assert.equal(aspectCropSuffix(1408, 768, { width: 9, height: 16 }), "=w432-h768-c");
	assert.equal(aspectCropSuffix(1408, 768, { width: 21, height: 9 }), "=w1408-h603-c");
	assert.equal(aspectCropSuffix(768, 1376, { width: 9, height: 16 }), "=w768-h1365-c");
});

test("aspectCropSuffix skips an exact or unknown source", () => {
	assert.equal(aspectCropSuffix(1024, 1024, { width: 1, height: 1 }), null);
	assert.equal(aspectCropSuffix(0, 0, { width: 1, height: 1 }), null);
	assert.equal(aspectCropSuffix(1408, 768, { width: 0, height: 1 }), null);
});

test("stripPngMetadata drops C2PA/text chunks and keeps pixels", () => {
	const original = fakePng(1408, 768);
	const stripped = stripPngMetadata(original);

	assert.equal(stripped.includes(Buffer.from("caBX")), false);
	assert.equal(stripped.includes(Buffer.from("tEXt")), false);
	assert.equal(stripped.includes(Buffer.from("IDAT")), true);
	assert.equal(stripped.includes(Buffer.from("IHDR")), true);
	assert.equal(stripped.includes(Buffer.from("IEND")), true);
	assert.deepEqual(sniffImage(stripped), {
		width: 1408,
		height: 768,
		mime: "image/png",
	});
	assert.ok(stripped.length < original.length);
});

test("stripPngMetadata returns non-PNG data unchanged", () => {
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
	assert.equal(stripPngMetadata(jpeg), jpeg);
});

test("stripPngMetadata leaves a clean PNG untouched", () => {
	const clean = Buffer.concat([
		PNG_SIGNATURE,
		chunk("IHDR", Buffer.alloc(13)),
		chunk("IEND", Buffer.alloc(0)),
	]);
	assert.equal(stripPngMetadata(clean), clean);
});

test("imageFullResUrl defaults to the full-size asset, never the preview", () => {
	const root = "https://lh3.googleusercontent.com/gg-dl/token";
	assert.equal(imageFullResUrl(root), `${root}=s0`);
	assert.equal(imageFullResUrl(`${root}=s1024-rj`), `${root}=s0`);
	assert.equal(imageFullResUrl(root, "=w1365-h768-c"), `${root}=w1365-h768-c`);
	assert.equal(
		imageFullResUrl("https://contribution.usercontent.google.com/download?c=1"),
		"https://contribution.usercontent.google.com/download?c=1",
	);
});
