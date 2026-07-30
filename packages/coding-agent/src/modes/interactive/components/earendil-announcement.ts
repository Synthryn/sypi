import { promises as fs } from "node:fs";
import { Container, Image, Spacer, Text } from "@synthryn/sypi-tui";
import { getBundledInteractiveAssetPath, isBunBinary } from "../../../config.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

const BLOG_URL = "https://mariozechner.at/posts/2026-04-08-ive-sold-out/";
const IMAGE_FILENAME = "clankolas.png";

const EMBEDDED_IMAGE_NAME = "interactive-clankolas-png.asset";

interface EmbeddedImage {
	readonly name: string;
	arrayBuffer(): Promise<ArrayBuffer>;
}

let imageLoad: Promise<string | undefined> | undefined;

async function loadImageBase64(): Promise<string | undefined> {
	if (imageLoad !== undefined) return imageLoad;
	imageLoad = loadImageBase64Once();
	return imageLoad;
}

async function loadImageBase64Once(): Promise<string | undefined> {
	try {
		if (!isBunBinary) {
			return (await fs.readFile(getBundledInteractiveAssetPath(IMAGE_FILENAME))).toString("base64");
		}
		const candidate = (globalThis as { Bun?: unknown }).Bun;
		const files = candidate !== null && typeof candidate === "object" ? (candidate as { embeddedFiles?: unknown }).embeddedFiles : undefined;
		if (!Array.isArray(files)) return undefined;
		const prefix = `${EMBEDDED_IMAGE_NAME.slice(0, EMBEDDED_IMAGE_NAME.lastIndexOf("."))}-`;
		const image = (files as readonly EmbeddedImage[]).find((file) => file.name.startsWith(prefix));
		if (image === undefined) return undefined;
		return Buffer.from(await image.arrayBuffer()).toString("base64");
	} catch {
		return undefined;
	}
}

export class EarendilAnnouncementComponent extends Container {
	static async create(): Promise<EarendilAnnouncementComponent> {
		return new EarendilAnnouncementComponent(await loadImageBase64());
	}

	private constructor(imageBase64: string | undefined) {
		super();

		this.addChild(new DynamicBorder((text) => theme.fg("accent", text)));
		this.addChild(new Text(theme.bold(theme.fg("accent", "pi has joined Earendil")), 1, 0));
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("muted", "Read the blog post:"), 1, 0));
		this.addChild(new Text(theme.fg("mdLink", BLOG_URL), 1, 0));
		this.addChild(new Spacer(1));

		if (imageBase64) {
			this.addChild(
				new Image(
					imageBase64,
					"image/png",
					{ fallbackColor: (text) => theme.fg("muted", text) },
					{ maxWidthCells: 56, filename: IMAGE_FILENAME },
				),
			);
			this.addChild(new Spacer(1));
		}

		this.addChild(new DynamicBorder((text) => theme.fg("accent", text)));
	}
}
