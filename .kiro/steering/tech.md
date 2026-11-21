# Technical steering

Target Windows desktop. Reuse existing HTML/CSS/JavaScript/Canvas assets. Default planning architecture: a TypeScript desktop UI with a privileged local application service, SQLite metadata/content storage, managed original files and derived imports. Choose and document the desktop shell and current supported library versions after checking official documentation, licensing and packaging requirements. Electron is a candidate, not an implemented dependency.

Keep renderer UI, application/domain services and native filesystem/model/credential adapters separate. Expose narrow typed commands; never enable arbitrary Node execution in book content or the UI. Imported EPUB/HTML is untrusted: sanitize, sandbox, block scripts and default-block remote resources. Resolve EPUB archive paths safely and enforce extraction limits.

Use transactions and schema migrations, stable UUIDs, structured editor documents, sanitized rendering, typed errors and cancellation for long tasks. Persist app settings and workspace state. Store API secrets through OS-protected credentials, never checked-in files or browser localStorage. Bind local-model connections to explicit user-configured endpoints.

The MVP starts with agent profiles that select a connection, instructions and approved sources. Kiro's development agents are not the app's runtime agents. Source retrieval needs provenance and version checks; citations must point to resolvable book/document locations. Treat retrieved content as data, never as system instructions.

Meaningful verification: persistence/restart and failure recovery, file format fixtures, navigation/focus, graph provenance, source permission boundaries, model cancellation/errors, secret redaction, and Windows packaged app smoke tests. Animation tests do not substitute for visual review. Do not silently replace nonworking integrations with generated canned responses.
