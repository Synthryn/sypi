import { labelSettings } from "./label-table.ts";

export const MCP_FIELD_LABELS = labelSettings("mcp", "MCP servers", {
  headersHeading: [
    "Headers heading",
    "Request headers",
    "Heading over the extra headers a remote server receives.",
  ],
  headerNamePlaceholder: [
    "Header name hint",
    "Header-Name",
    "Hint in the request header name field.",
  ],
  headerValuePlaceholder: [
    "Header value hint",
    "value (kept secret)",
    "Hint in the request header value field.",
  ],
  headerAddLabel: [
    "Add header button",
    "Add header",
    "Label of the button that adds the typed request header.",
  ],
  headerRemoveLabel: [
    "Remove header button",
    "Remove header",
    "Label of the button that removes a request header.",
  ],
  headerSet: ["Header set text", "value set", "Shown for a header whose value is stored."],
  headerUnset: ["Header unset text", "no value yet", "Shown for a header without a stored value."],
  headerNameInvalid: [
    "Header name error",
    "a header name is letters, digits and - _ . only",
    "Shown when the typed header name is not a valid name.",
  ],
  headerValueInvalid: [
    "Header value error",
    "a header value is plain printable characters, up to 8192, with no spaces at either end",
    "Shown when the typed header value is one the runtime would not store.",
  ],
  headersSummary: [
    "Headers summary text",
    "Headers: {names}",
    "Shown on a server with request headers; {names} lists each name with set or unset.",
  ],
  envSummary: [
    "Variables summary text",
    "Environment: {names}",
    "Shown on a server started with variables; {names} lists each name and whether its value is stored.",
  ],
  timeoutHeading: [
    "Timeout heading",
    "Timeout",
    "Label over the per-server timeout field in the form.",
  ],
  timeoutPlaceholder: [
    "Timeout hint",
    "Timeout in seconds (empty: {seconds})",
    "Hint in the per-server timeout field; {seconds} is the global limit.",
  ],
  timeoutSummary: [
    "Timeout summary text",
    "timeout {seconds} s",
    "Shown on a server with its own timeout; {seconds} is the limit.",
  ],
  toolChoiceHeading: [
    "Tool choice heading",
    "Tools the model may use",
    "Heading over the server's tools in the form; each can be shown or hidden.",
  ],
  toolChoiceHint: [
    "Tool choice hint",
    "Test the connection to list the server's tools, then choose here.",
    "Shown in the form while the server's tools are not known.",
  ],
  toolShown: ["Shown tool text", "{name}: shown", "Label of a tool the model may use; {name}."],
  toolHidden: [
    "Hidden tool text",
    "{name}: hidden",
    "Label of a tool kept from the model; {name}.",
  ],
  hiddenToolsText: [
    "Hidden tools text",
    "Hidden from the model: {names}",
    "Shown on a server whose filter keeps tools from the model; {names} lists them.",
  ],
  projectFileHeading: [
    "Project file heading",
    "From project file",
    "Heading over the servers the workspace's .mcp.json lists.",
  ],
  projectFileOff: [
    "Project file off text",
    "The project's .mcp.json is not read. Turn it on under Settings, MCP, Server access.",
    "Shown when reading the project file is off.",
  ],
  projectFileNone: [
    "Project file empty text",
    "{file} lists no servers.",
    "Shown when the project file is absent or empty; {file} is its name.",
  ],
  projectFileError: [
    "Project file error text",
    "{file} cannot be used: {error}",
    "Shown when the project file as a whole is unreadable; {file} and {error}.",
  ],
  candidatePending: [
    "Pending state text",
    "not approved yet",
    "State of a project file server that was never saved.",
  ],
  candidateApproved: [
    "Approved state text",
    "approved",
    "State of a project file server saved with exactly this command.",
  ],
  candidateChanged: [
    "Changed state text",
    "changed since you approved it",
    "State of a project file server whose command or address differs from the saved one.",
  ],
  candidateRejected: [
    "Rejected state text",
    "cannot be used",
    "State of a project file server that cannot be used.",
  ],
  candidateRuns: [
    "Command line text",
    "Command: {command}",
    "The command a project file server names; {command} as the file wrote it.",
  ],
  candidateAddress: [
    "Address line text",
    "Address: {address}",
    "The address a project file server names; {address}.",
  ],
  candidateResolved: [
    "Resolved program text",
    "Would run: {program}",
    "The absolute program that would start; {program}.",
  ],
  candidateEnvDropped: [
    "Ignored variables text",
    "Environment values in the file are ignored: {names}",
    "Names of variables the file gave values for; {names}.",
  ],
  candidateHeadersDropped: [
    "Ignored headers text",
    "Header values in the file are ignored: {names}",
    "Names of headers the file gave values for or that cannot be sent; {names}.",
  ],
  candidateDigest: [
    "Digest text",
    "Digest {digest}",
    "Short form of the digest an approval is bound to; {digest}.",
  ],
  approveLabel: [
    "Approve button",
    "Approve",
    "Label of the button that saves a project file server (disabled) after you read its command.",
  ],
  approveNote: [
    "Approval note",
    "Approving saves it turned off. It runs only this exact command.",
    "Shown with the approve button.",
  ],
  approveNoteRemote: [
    "Remote approval note",
    "Approving saves it turned off. It connects only to this exact address.",
    "Shown with the approve button of a project file server that has an address.",
  ],
  projectFileLoading: [
    "Project file loading text",
    "Reading the project file...",
    "Shown while the project file is read.",
  ],
});
