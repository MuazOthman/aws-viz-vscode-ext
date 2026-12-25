# AWS-Viz

Generate TypeScript and AWS SAM template code for serverless applications from diagrams.

The diagrams are drawn with [diagrams.net](https://www.diagrams.net) (formerly [draw.io](https://draw.io)), which is free and open source. There are [sample diagrams](https://github.com/MuazOthman/aws-viz/tree/master/Sample%20Files) to start from. The [Draw.io Integration extension](https://marketplace.visualstudio.com/items?itemName=hediet.vscode-drawio) lets you draw inside VS Code; it is optional.

## Generating code

Right-click a `.drawio` file in the Explorer and choose **AWS-Viz: Generate/Update Code**, or open the file and use the button at the top right of the editor.

AWS-Viz writes what it is about to do to the **AWS-Viz** output channel, then asks for confirmation in a dialog that says how many files it will write and lists them. Nothing is written unless you press **Generate**. Closing the dialog or pressing Escape cancels.

The code is written to the project folder. That is the nearest folder, from the diagram upwards, that has an `aws-viz.config.json` or `aws-viz.lock.json`; if there is none, the workspace folder that contains the diagram; and for a diagram outside every workspace folder, the diagram's own folder. In a multi-root workspace each diagram uses its own folder.

## What depends on the library version

The extension contains the [aws-viz](https://github.com/MuazOthman/aws-viz) library. This version of the extension is built with aws-viz 0.0.19, which provides code generation from `.drawio` files as described above.

The rest of this page describes features that need version 0.1 or later of the library. The extension finds out at run time which library it has. Until a build with 0.1 is published, the commands below are disabled and their menu entries are hidden.

### More diagram types

`.dio`, `.drawio.svg` and `.drawio.png` files are accepted as well as `.drawio`.

### The plan before anything is written

**Generate/Update Code** shows the plan in the output channel: the resources added, changed and removed, the permissions granted and withdrawn, and the files. Then it asks:

- If you and the diagram both changed the same value in `template.yaml`, it asks which one to keep: **Keep mine** or **Use the diagram's**.
- If a resource that holds data (a table, a bucket, a queue) is no longer in the diagram, it names the resource and asks before removing it. The final confirmation names it again.
- If the diagram has errors, nothing is written.

**AWS-Viz: Show Plan** shows the same plan as a list. Pick a file to see its changes in the diff editor. **Apply Plan** and **Back to the Plan** are buttons in the title bar of that diff editor. A plan is not applied if a file it read has changed since; plan again in that case.

### Problems

When you open or save a diagram or `aws-viz.config.json`, the problems AWS-Viz finds are listed in the Problems view. When the diagram is open as text and not compressed, a problem is shown on the line of its shape; otherwise on the first line. Some problems have a quick fix (the light bulb), which changes the diagram for you. Quick fixes are available when the diagram is open as text.

### Preview

**AWS-Viz: Open Preview to the Side** shows the diagram as AWS-Viz understands it, with its problems, and redraws it when you save. If the library has no renderer, the preview lists the resources and connections instead of drawing them.

Click a function to open its handler. Click any other resource to open `template.yaml` at that resource.

The preview loads nothing from the network and treats every label as plain text.

### Between the diagram and the code

- **AWS-Viz: Reveal Resource in Template** asks for a resource and opens `template.yaml` at it.
- **AWS-Viz: Show in Diagram Preview**, in the context menu of a handler file or of `template.yaml`, opens the preview with the resource of that file or line marked. It needs the `aws-viz.lock.json` that generating code creates.

### Settings of a resource

**AWS-Viz: Edit Settings of a Resource** asks for a resource, then for one of the settings its kind has (for a function: memory, timeout, runtime and so on), then for the value. The value is checked and written to the shape in the diagram. Generate the code afterwards to apply it. This works for `.drawio` and `.dio` files, not for diagram images.

## Commands

| Command | Needs |
|---|---|
| AWS-Viz: Generate/Update Code | any version |
| AWS-Viz: Show Plan | aws-viz 0.1 |
| AWS-Viz: Apply Plan | aws-viz 0.1 |
| AWS-Viz: Back to the Plan | aws-viz 0.1 |
| AWS-Viz: Open Preview to the Side | aws-viz 0.1 |
| AWS-Viz: Reveal Resource in Template | aws-viz 0.1 |
| AWS-Viz: Show in Diagram Preview | aws-viz 0.1 |
| AWS-Viz: Edit Settings of a Resource | aws-viz 0.1 |

## Workspace Trust

`aws-viz.config.json` can name plugins, and plugins are code that runs inside VS Code. AWS-Viz loads plugins only when the workspace is trusted. In Restricted Mode everything else works, and the Problems view says which plugins were not loaded.

AWS-Viz collects no telemetry and makes no network requests.

## Requirements

- VS Code 1.95 or later.
- To deploy the generated code you need an [AWS account](https://aws.amazon.com) and the [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/what-is-sam.html).
- To build the generated code you need [Node.js](https://nodejs.org) and npm. Use a Node.js version that AWS Lambda currently supports.

## Development

```
yarn install --frozen-lockfile
yarn lint
yarn compile     # type-checks to out/ (used by the tests) and bundles dist/extension.js
yarn test
```

The tests run without VS Code, against a small stand-in for its API (`test/helpers/fake-vscode.js`). To run them against another build of the library, name its folder:

```
AWS_VIZ_LIBRARY=/path/to/aws-viz yarn test
```

`yarn test:host` runs a few checks inside a real VS Code, which it downloads to `.vscode-test/` (on Linux without a display: `xvfb-run -a yarn test:host`). Run `yarn compile` first.

Releases are published by `.github/workflows/publish.yml` when a tag `vX.Y.Z` is pushed. A tag `vX.Y.Z-beta.N` publishes a pre-release; see the comments in that file for how to number them.

## Notice of Non-Affiliation and Disclaimer

AWS-Viz is not affiliated, associated, authorized, endorsed by, or in any way officially connected with AWS nor diagrams.net.
