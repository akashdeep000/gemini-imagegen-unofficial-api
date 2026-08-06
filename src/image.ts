/**
 * Zero-dep PNG/JPEG/WebP/GIF size sniffing (IHDR / SOF0 / VP8 / GIF header).
 */

export interface ImageMeta {
	width: number;
	height: number;
	mime: string;
}

export function sniffImage(data: Buffer): ImageMeta {
	if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
		return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), mime: "image/png" };
	}
	if (data.length > 4 && data.readUInt16BE(0) === 0xffd8) {
		const m = scanJpeg(data);
		if (m) return { ...m, mime: "image/jpeg" };
	}
	if (
		data.length > 30 &&
		data.toString("ascii", 0, 4) === "RIFF" &&
		data.toString("ascii", 8, 12) === "WEBP"
	) {
		return {
			width: data.readUInt16LE(26) & 0x3fff,
			height: data.readUInt16LE(28) & 0x3fff,
			mime: "image/webp",
		};
	}
	if (data.length > 10 && data.toString("ascii", 0, 6) === "GIF89a") {
		return { width: data.readUInt16LE(6), height: data.readUInt16LE(8), mime: "image/gif" };
	}
	return { width: 0, height: 0, mime: "application/octet-stream" };
}

function scanJpeg(data: Buffer): { width: number; height: number } | null {
	let i = 2;
	while (i + 9 < data.length) {
		if (data[i] !== 0xff) {
			i++;
			continue;
		}
		const marker = data[i + 1];
		if (marker === undefined) break;
		if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
			i += 2;
			continue;
		}
		const len = data.readUInt16BE(i + 2);
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return { height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
		}
		i += 2 + len;
	}
	return null;
}
