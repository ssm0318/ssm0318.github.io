import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const funDir = path.join(root, "_fun");
const outputPath = path.join(root, "src", "data", "fun.json");

const frontmatterPattern = /^---\s*\n([\s\S]*?)\n---/;

const videoIdFromEmbed = (url = "") => {
  const match = url.match(/\/embed\/([^?]+)/);
  return match?.[1] || "";
};

const readFunEntry = (file) => {
  const source = fs.readFileSync(path.join(funDir, file), "utf8");
  const match = source.match(frontmatterPattern);

  if (!match) {
    throw new Error(`Missing frontmatter in ${file}`);
  }

  const data = YAML.parse(match[1]) || {};

  return {
    slug: file.replace(/\.markdown$/, ""),
    title: data.title,
    link: data.link,
    importance: Number(data.importance),
    category: data.category || [],
    videoId: videoIdFromEmbed(data.link),
  };
};

if (!fs.existsSync(funDir)) {
  throw new Error(`Missing fun collection at ${path.relative(root, funDir)}`);
}

const projects = fs
  .readdirSync(funDir)
  .filter((file) => file.endsWith(".markdown"))
  .map(readFunEntry)
  .sort((a, b) => a.importance - b.importance);

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(projects, null, 2)}\n`);

console.log(`Wrote ${projects.length} fun videos to ${path.relative(root, outputPath)}`);
