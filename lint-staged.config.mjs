import path from 'node:path';

const createEslintCommand = (workspaceDir) => (filenames) => {
  const relativeFiles = filenames
    .map((file) => `"${path.relative(process.cwd(), file).replaceAll('\\', '/')}"`)
    .join(' ');
  return `node ${workspaceDir}/node_modules/eslint/bin/eslint.js --config ${workspaceDir}/eslint.config.mjs --max-warnings=0 ${relativeFiles}`;
};

export default {
  'backend/**/*.{ts,mts,cts,js,mjs,cjs}': createEslintCommand('backend'),
  'frontend/**/*.{ts,tsx,mts,cts,js,mjs,cjs}': createEslintCommand('frontend'),
  '*.{ts,tsx,mts,cts,js,mjs,cjs,json,md,css,html}': ['prettier --check'],
};
