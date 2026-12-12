const ts = require('typescript');

/**
 * Lightweight CommonJS transpiler for ESM-only dependencies (e.g. MSW v3) under Jest,
 * normalizing `.mjs` extensions to `.js` so TypeScript emits CommonJS and rewriting `import.meta.*`.
 */
module.exports = {
  process(sourceText, sourcePath) {
    const rewritten = sourceText
      .replace(/\bimport\.meta\.url\b/g, 'require("node:url").pathToFileURL(__filename).href')
      .replace(/\bimport\.meta\.dirname\b/g, '__dirname')
      .replace(/\bimport\.meta\.filename\b/g, '__filename')
      .replace(/\bimport\.meta\.env\b/g, 'process.env')
      .replace(/\bimport\.meta\.hot\b/g, 'undefined')
      .replace(
        /\bimport\.meta\.resolve\b/g,
        '((specifier) => require("node:url").pathToFileURL(require.resolve(specifier)).href)',
      );

    const normalizedFileName = sourcePath.replace(/\.mjs$/i, '.js');
    const result = ts.transpileModule(rewritten, {
      fileName: normalizedFileName,
      compilerOptions: {
        allowJs: true,
        module: ts.ModuleKind.CommonJS,
        moduleResolution: ts.ModuleResolutionKind.Node10,
        esModuleInterop: true,
        target: ts.ScriptTarget.ES2022,
      },
    });
    return { code: result.outputText };
  },
};
