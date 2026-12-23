# Contributor rules

The viewer observes explicitly selected local Agency sessions. Never add a
dependency from Agency to this viewer: no acknowledgement, callback, hook,
extra model call, or write to session state. Treat native event schemas as
version-sensitive. Unknown events must not imply agent relationships.

Use synthetic fixtures in the repository. Never commit session logs, tool
arguments, prompts, credentials, or personal session IDs. Bind only to
loopback, keep the browser payload allowlisted, and only show recorded titles
and display names, never invent a name from a path or prompt. Measure before
claiming performance parity. Run `python -m unittest discover -s tests -v`.
