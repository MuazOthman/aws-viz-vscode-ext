# Changelog

## Unreleased

### Fixed

- Code was written when the "Yes" item of the confirmation was only highlighted, so pressing Escape could still write files. The confirmation is now a dialog, and files are written only after its **Generate** button is pressed.
- Diagrams could not be read on Windows, because the path was taken from the wrong part of the file's address.
- The first workspace folder was always used as the project folder, and the command failed with no folder open. The folder that contains the diagram is used now, also in multi-root workspaces; a diagram outside every workspace folder uses its own folder.
- A failure was reported as an information message without the reason, and logged as `{}`. It is now an error message with the reason, and the log has the details.

### Added

- The project folder can be a folder inside the workspace folder: the nearest one, from the diagram upwards, with an `aws-viz.config.json` or `aws-viz.lock.json`.
- The generate command also works from a custom editor, such as the Draw.io Integration extension.
- With version 0.1 or later of the aws-viz library (the extension detects which library it contains; this build contains 0.0.19, so these are not active yet):
  - `.dio`, `.drawio.svg` and `.drawio.png` diagrams.
  - The plan in the output channel before the confirmation, questions for conflicts ("Keep mine" or "Use the diagram's") and for removing resources that hold data.
  - **Show Plan**: the changed files as a list, a diff per file, and **Apply Plan**.
  - Problems of the diagram and of `aws-viz.config.json` in the Problems view, with quick fixes.
  - **Open Preview to the Side**: the diagram and its problems, redrawn on save. Clicking a function opens its handler; clicking another resource opens the template at it.
  - **Reveal Resource in Template** and **Show in Diagram Preview**.
  - **Edit Settings of a Resource**.
- Workspace Trust: plugins named in `aws-viz.config.json` are loaded only in a trusted workspace.

### Changed

- The extension is bundled into one file, which makes it smaller and faster to start.
- VS Code 1.95 or later is required.
- The extension starts when a workspace contains a diagram, so that problems can be shown without running a command first.
