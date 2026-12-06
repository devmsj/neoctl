import { copyFile, mkdir } from "node:fs/promises";

const destination = new URL("../dist/context/", import.meta.url);
await mkdir(destination, { recursive: true });
for (const file of ["system.md", "butler.md"]) await copyFile(new URL(`../src/context/${file}`, import.meta.url), new URL(file, destination));
