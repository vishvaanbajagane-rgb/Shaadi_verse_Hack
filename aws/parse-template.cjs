const yaml = require("js-yaml");
const fs = require("fs");
let source = fs.readFileSync("aws/template.yaml", "utf8");
source = source.replace(/!Ref ([A-Za-z0-9:.]+)/g, "\"REF:$1\"");
source = source.replace(/!GetAtt ([A-Za-z0-9:.]+)/g, "\"GETATT:$1\"");
source = source.replace(/!Sub ([^\n]+)/g, (match, expression) => {
  const clean = expression.replace(/\r$/, "").replace(/^"(.*)"$/, "$1").replace(/"/g, "");
  return "\"SUB:" + clean + "\"";
});
yaml.load(source);
console.log("YAML parsed");
