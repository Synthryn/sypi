#!/usr/bin/env node

import { createCanvas } from "canvas";
import { mkdirSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const scriptFilename = fileURLToPath(import.meta.url);
const scriptDirname = dirname(scriptFilename);

// Create a 200x200 canvas
const canvas = createCanvas(200, 200);
const ctx = canvas.getContext("2d");

// Fill background with white
ctx.fillStyle = "white";
ctx.fillRect(0, 0, 200, 200);

// Draw a red circle in the center
ctx.fillStyle = "red";
ctx.beginPath();
ctx.arc(100, 100, 50, 0, Math.PI * 2);
ctx.fill();

// Save the image
const buffer = canvas.toBuffer("image/png");
const outputPath = join(scriptDirname, "..", "test", "data", "red-circle.png");

// Ensure the directory exists
mkdirSync(join(scriptDirname, "..", "test", "data"), { recursive: true });

writeFileSync(outputPath, buffer);
process.stdout.write(`Generated test image at: ${outputPath}\n`);
