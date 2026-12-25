// Bundles the extension and the aws-viz library into dist/extension.js.
// `tsc` (run first by `yarn compile`) checks the types and writes out/, which the tests load.
const esbuild = require("esbuild");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const options = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  target: "node20",
  // Provided by VS Code at run time.
  external: ["vscode"],
  minify: production,
  sourcemap: !production,
  logLevel: "info",
  plugins: watch ? [announce()] : [],
};

// Lines the watch task in .vscode/tasks.json waits for.
function announce() {
  return {
    name: "announce",
    setup(build) {
      build.onStart(() => console.log("[watch] build started"));
      build.onEnd(() => console.log("[watch] build finished"));
    },
  };
}

async function main() {
  if (watch) {
    const context = await esbuild.context(options);
    await context.watch();
  } else {
    await esbuild.build(options);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
