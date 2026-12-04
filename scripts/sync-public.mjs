import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const siteData = JSON.parse(fs.readFileSync(path.join(root, "src/data/site.json"), "utf8"));
const redirects = JSON.parse(fs.readFileSync(path.join(root, "src/data/redirects.json"), "utf8"));

const rootHtmlEntries = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
  .map((entry) => [entry.name, entry.name]);

const copyEntries = [
  ["assets", "assets"],
  ...rootHtmlEntries,
  ["CNAME", "CNAME"],
  ["favicon.svg", "favicon.svg"],
  ["robots.txt", "robots.txt"],
];

const analyticsSnippet = (measurementId) => `<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=${measurementId}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag("js", new Date());
  gtag("config", "${measurementId}");
</script>`;

const removeIfExists = (target) => {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
};

const walkHtmlFiles = (directory) => {
  if (!fs.existsSync(directory)) return [];

  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return walkHtmlFiles(fullPath);
    return entry.isFile() && entry.name.endsWith(".html") ? [fullPath] : [];
  });
};

const injectAnalytics = (filePath) => {
  const measurementId = siteData.googleAnalyticsId;
  if (!measurementId) return;

  const html = fs.readFileSync(filePath, "utf8");
  if (html.includes("googletagmanager.com/gtag/js")) return;

  const snippet = analyticsSnippet(measurementId);
  const nextHtml = /<\/head>/i.test(html)
    ? html.replace(/<\/head>/i, `${snippet}\n</head>`)
    : `${snippet}\n${html}`;

  fs.writeFileSync(filePath, nextHtml);
};

const copyPdfAliases = () => {
  for (const [from, to] of Object.entries(redirects)) {
    if (!from.startsWith("/assets/pdf/") || !to.startsWith("/assets/pdf/")) continue;
    if (!from.endsWith(".pdf") || !to.endsWith(".pdf")) continue;

    const source = path.join(publicDir, to);
    const target = path.join(publicDir, from);

    if (!fs.existsSync(source)) {
      throw new Error(`Missing PDF redirect source: ${to}`);
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
};

fs.mkdirSync(publicDir, { recursive: true });

// Remove generated copies of retired pages left by earlier builds.
for (const retired of ["info498c", "whoami-study", "whoami-dropout", "whoami-study.html", "survey.html"]) {
  removeIfExists(path.join(publicDir, retired));
}

for (const [sourceRelative, targetRelative] of copyEntries) {
  const source = path.join(root, sourceRelative);
  const target = path.join(publicDir, targetRelative);
  if (!fs.existsSync(source)) continue;

  removeIfExists(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, {
    recursive: true,
    filter: (entry) => !entry.includes(`${path.sep}.DS_Store`),
  });
}

copyPdfAliases();

for (const htmlFile of walkHtmlFiles(publicDir)) {
  injectAnalytics(htmlFile);
}

fs.writeFileSync(path.join(publicDir, ".nojekyll"), "");

console.log(`Synced static passthrough files to ${path.relative(root, publicDir)}/`);
