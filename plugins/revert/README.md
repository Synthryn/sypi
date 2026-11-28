# Revert a change (revert)

The write behind the **Review changes** page's Revert button. `/revert-hunk <json>` undoes one change in a workspace file: the page hands it the file, the text the change left there (`now`) and the text it replaced (`was`), as JSON. Nothing is written until you approve the write in the approval dock, which shows the change as a diff.

## What is refused

Each refusal writes nothing and names the file, so the page can show it on the change it was for.

- The text the change left is not in the file exactly once, as whole lines: the file changed since the edit, and a revert never guesses where a change went.
- The path is outside the workspace, is not a plain file, no longer exists, or is larger than 1 MB.
- Either side of the change is larger than 12,000 characters.
- The write is denied, or the file changed while the approval waited (the host checks the file's digest again at the last moment).

A change that only added lines is reverted by removing those lines and one line break, so no blank line is left behind.

## Authority and data access

The manifest requests only `workspace.write`. It reads the one file named, inside the workspace root, and nothing else; every write asks for approval, even with the capability declared. The package has no settings and publishes no view.
