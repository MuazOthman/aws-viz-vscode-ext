// Runs test/host/suite.js inside a real VS Code, which is downloaded to .vscode-test/ the first time.
//
//   yarn compile && yarn test:host              (on Linux without a display: xvfb-run -a yarn test:host)
//
// By default it tests this folder, whose bundle contains the published aws-viz library. To test a
// build of the extension with the 0.1+ engine inside, name its folder and say what to expect:
//
//   AWS_VIZ_EXTENSION=/path/to/extension AWS_VIZ_EXPECT_ENGINE=new yarn test:host
const { runTests } = require("@vscode/test-electron");
const fs = require("fs");
const os = require("os");
const path = require("path");

async function main() {
  const root = path.join(__dirname, "..", "..");
  const fixture = "simple-dynamodb-backed-api.drawio";
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aws-viz-host-")));
  const workspace = path.join(temp, "workspace");
  fs.mkdirSync(workspace);
  fs.copyFileSync(path.join(root, "test", "fixtures", fixture), path.join(workspace, fixture));
  try {
    await runTests({
      extensionDevelopmentPath: process.env.AWS_VIZ_EXTENSION ? path.resolve(process.env.AWS_VIZ_EXTENSION) : root,
      extensionTestsPath: path.join(__dirname, "suite.js"),
      extensionTestsEnv: { AWS_VIZ_EXPECT_ENGINE: process.env.AWS_VIZ_EXPECT_ENGINE ?? "" },
      launchArgs: [
        workspace,
        "--disable-extensions",
        "--disable-workspace-trust",
        "--disable-gpu",
        `--user-data-dir=${path.join(temp, "user-data")}`,
        // Chromium refuses to run as root with its sandbox, which is how containers often run.
        ...(process.getuid && process.getuid() === 0 ? ["--no-sandbox"] : []),
      ],
    });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
