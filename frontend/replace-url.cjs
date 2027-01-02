const fs = require("fs");
const path = require("path");
const { parse } = require("@babel/parser");
const MagicString = require("magic-string").default || require("magic-string");

const URL_TEXT = "https://portfoliomanager-x896.onrender.com";
const ENV = "import.meta.env.VITE_APP_BACKEND_URL";
const apply = process.argv.includes("--apply");

const listFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : listFiles(full);
    return /\.(jsx?|tsx?)$/.test(entry.name) ? [full] : [];
  });

const parseCode = (code, file) =>
  parse(code, {
    sourceType: "module",
    plugins: /\.tsx?$/.test(file) ? ["jsx", "typescript"] : ["jsx"]
  });

const toExpression = (value) => {
  if (value === URL_TEXT || value === `${URL_TEXT}/`) {
    return value.endsWith("/") ? `\`\${${ENV}}/\`` : ENV;
  }
  const safe = value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
  return `\`${safe.split(URL_TEXT).join(`\${${ENV}}`)}\``;
};

const transform = (code, file) => {
  const output = new MagicString(code);
  let count = 0;

  const visit = (node, parent) => {
    if (!node || typeof node.type !== "string") return;

    if (node.type === "StringLiteral" && node.value.includes(URL_TEXT) && !/^(Import|Export)/.test(parent.type)) {
      let text = toExpression(node.value);
      if (parent.type === "JSXAttribute") text = `{${text}}`;
      else if (parent.type === "ObjectProperty" && parent.key === node && !parent.computed) text = `[${text}]`;
      output.overwrite(node.start, node.end, text);
      count += 1;
    }

    if (node.type === "TemplateElement") {
      const raw = code.slice(node.start, node.end);
      let index = raw.indexOf(URL_TEXT);
      while (index !== -1) {
        output.overwrite(node.start + index, node.start + index + URL_TEXT.length, `\${${ENV}}`);
        count += 1;
        index = raw.indexOf(URL_TEXT, index + URL_TEXT.length);
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (key === "comments" || key.endsWith("Comments")) continue;
      if (Array.isArray(child)) child.forEach((item) => visit(item, node));
      else if (child && typeof child.type === "string") visit(child, node);
    }
  };

  visit(parseCode(code, file).program, { type: "File" });
  return { count, result: output.toString() };
};

let total = 0;
for (const file of listFiles(process.argv[2] || "src")) {
  const code = fs.readFileSync(file, "utf8");
  if (!code.includes(URL_TEXT)) continue;
  try {
    const { count, result } = transform(code, file);
    parseCode(result, file);
    if (count && apply) fs.writeFileSync(file, result);
    total += count;
    console.log(`${apply ? "Changed" : "Would change"} ${count} in ${file}`);
    if (result.includes(URL_TEXT)) console.log(`  Check by hand (comment or plain text): ${file}`);
  } catch (err) {
    console.log(`  Skipped ${file}: ${err.message}`);
  }
}
console.log(`${total} replacements ${apply ? "made" : "found (add --apply to write them)"}`);