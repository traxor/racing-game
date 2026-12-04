// Imported first by eslint.config.js: points `require("typescript")` at the "typescript5" devDependency
// (TypeScript 5.9, which has the JS compiler API) for the lint process only. TypeScript 7 (used by
// `npm run typecheck`/`build`) has no JS API and typescript-eslint refuses it. Delete this file and
// the "typescript5" devDependency once typescript-eslint supports TypeScript 7.
import Module from "node:module";

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const redirected =
    request === "typescript" || request.startsWith("typescript/") ? `typescript5${request.slice(10)}` : request;
  return resolveFilename.call(this, redirected, ...rest);
};
